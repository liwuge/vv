#!/usr/bin/env node
// Upload VV's signed desktop assets and build latest.json without relying on
// tauri-action's one-shot uploader.  Every GitHub API operation is retried,
// and uploads are reconciled against the asset list so a timeout after the
// server accepted the file does not create a duplicate or fail the build.
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"

const API_TIMEOUT_MS = positiveInteger(process.env.VV_RELEASE_HTTP_TIMEOUT_MS, 30_000)
const UPLOAD_TIMEOUT_MS = positiveInteger(process.env.VV_RELEASE_UPLOAD_TIMEOUT_MS, 120_000)
const API_ATTEMPTS = 6
const UPLOAD_ATTEMPTS = 6
const VERIFY_ATTEMPTS = 6

const HELP = [
  "用法：",
  "  node scripts/release-assets.mjs upload --release-id ID --version X.Y.Z --platform macos|windows --arch arm64|x64 --target TARGET",
  "      根据版本、平台和目标目录找到本次 Tauri 构建产物，带重试上传到草稿 Release。",
  "  node scripts/release-assets.mjs manifest --release-id ID --version X.Y.Z --output PATH [--notes-file PATH]",
  "      从草稿 Release 的 .sig 和资产 URL 生成 latest.json（只写本地）；--notes-file 文件存在时把其内容写入 notes。",
  "  node scripts/release-assets.mjs upload-files --release-id ID --file PATH [--file PATH ...]",
  "      带重试上传指定文件（按文件名命名资产），上传后核对大小和 SHA-256。",
  "环境变量：GH_TOKEN（或 GITHUB_TOKEN）、GITHUB_REPOSITORY、GITHUB_API_URL。",
].join("\n")

function positiveInteger(raw, fallback) {
  const value = Number(raw)
  return Number.isInteger(value) && value > 0 ? value : fallback
}

function sha256(data) {
  return createHash("sha256").update(data).digest("hex")
}

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

function delayFor(attempt) {
  return Math.min(1_000 * 2 ** (attempt - 1), 20_000)
}

function errorText(error) {
  const cause = error?.cause
  const causeText = cause instanceof Error ? cause.message : cause ? String(cause) : ""
  return [error instanceof Error ? error.message : String(error), causeText].filter(Boolean).join(" → ")
}

function canRetry(error) {
  const status = error?.status
  return !(typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 429)
}

async function retry(label, task, attempts = API_ATTEMPTS) {
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await task(attempt)
    } catch (error) {
      lastError = error
      if (attempt === attempts || !canRetry(error)) throw error
      const delay = delayFor(attempt)
      console.warn("⚠ " + label + " 第 " + attempt + "/" + attempts + " 次失败：" + errorText(error) + "；" + delay + " ms 后重试")
      await sleep(delay)
    }
  }
  throw lastError
}

function createContext(values) {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  if (!token) throw new Error("缺少 GH_TOKEN 或 GITHUB_TOKEN。")
  const repo = values.repo || process.env.GITHUB_REPOSITORY
  if (!repo || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error("缺少仓库：请传 --repo owner/name 或设置 GITHUB_REPOSITORY。")
  }
  const api = (process.env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "")
  return { token, repo, api, requestTimeoutMs: API_TIMEOUT_MS, uploadTimeoutMs: UPLOAD_TIMEOUT_MS }
}

function headers(context, extra = {}) {
  return {
    accept: "application/vnd.github+json",
    authorization: "Bearer " + context.token,
    "x-github-api-version": "2022-11-28",
    "user-agent": "vv-release-assets",
    ...extra,
  }
}

function httpError(status, text, statusText) {
  const error = new Error("GitHub API " + status + ": " + (text.trim() || statusText || "请求失败").slice(0, 500))
  error.status = status
  return error
}

async function requestJson(context, url, options = {}) {
  let response
  try {
    response = await fetch(url, {
      method: options.method || "GET",
      headers: headers(context, options.headers),
      body: options.body,
      redirect: "follow",
      signal: AbortSignal.timeout(options.timeoutMs || context.requestTimeoutMs),
    })
  } catch (error) {
    throw new Error("请求 GitHub 失败：" + errorText(error), { cause: error })
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "")
    throw httpError(response.status, text, response.statusText)
  }
  if (response.status === 204) return null
  return await response.json()
}

function parseReleaseId(raw) {
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error("无效的 --release-id：" + raw)
  return value
}

function releasePath(context, releaseId, suffix = "") {
  return context.api + "/repos/" + context.repo + "/releases/" + releaseId + suffix
}

async function getRelease(context, releaseId) {
  return retry("读取 Release #" + releaseId, () => requestJson(context, releasePath(context, releaseId)))
}

async function listAssets(context, releaseId) {
  const assets = []
  for (let page = 1; ; page += 1) {
    const chunk = await retry("列出 Release 资产（第 " + page + " 页）", () =>
      requestJson(context, releasePath(context, releaseId, "/assets?per_page=100&page=" + page)),
    )
    if (!Array.isArray(chunk)) throw new Error("GitHub 资产列表响应格式异常。")
    assets.push(...chunk)
    if (chunk.length < 100) return assets
  }
}

function matchesAsset(asset, expected) {
  return (
    asset?.name === expected.name &&
    asset?.state === "uploaded" &&
    asset?.size === expected.size &&
    asset?.digest === "sha256:" + expected.sha256
  )
}

function fileExpected(path, name = basename(path)) {
  const data = readFileSync(path)
  if (data.length === 0) throw new Error("拒绝上传空文件：" + path)
  return {
    name,
    size: data.length,
    sha256: sha256(data),
    data,
  }
}

function describeExisting(asset) {
  return "state=" + asset.state + " size=" + asset.size + " digest=" + (asset.digest || "null")
}

async function uploadAssetOnce(context, release, expected) {
  if (!release.upload_url) throw new Error("Release 响应缺少 upload_url。")
  const endpoint = release.upload_url.includes("{") ? release.upload_url.slice(0, release.upload_url.indexOf("{")) : release.upload_url
  const url = new URL(endpoint)
  url.searchParams.set("name", expected.name)
  url.searchParams.set("label", expected.name)
  let response
  try {
    response = await fetch(url, {
      method: "POST",
      headers: headers(context, {
        accept: "application/vnd.github+json",
        "content-type": "application/octet-stream",
        "content-length": String(expected.size),
      }),
      body: expected.data,
      signal: AbortSignal.timeout(context.uploadTimeoutMs),
    })
  } catch (error) {
    throw new Error("上传 " + expected.name + " 的请求失败：" + errorText(error), { cause: error })
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "")
    throw httpError(response.status, text, response.statusText)
  }
  // Consume the body so the connection is released before checking the next file.
  await response.arrayBuffer()
  return response.status
}

async function ensureAsset(context, release, expected, index, total) {
  for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt += 1) {
    const assets = await listAssets(context, release.id)
    const existing = assets.filter((asset) => asset.name === expected.name)
    if (existing.length > 1) throw new Error("Release 中存在多个同名资产 " + expected.name + "，拒绝自动修改。")
    const asset = existing[0]
    if (matchesAsset(asset, expected)) {
      console.log("✓ [" + index + "/" + total + "] " + expected.name + " 已存在且 SHA-256 一致，跳过")
      return "skipped"
    }
    if (asset && asset.state === "uploaded") {
      console.log("↻ [" + index + "/" + total + "] " + expected.name + " 内容与本次构建不同（" + describeExisting(asset) + "），删除后重传")
      await retry("删除旧资产 " + expected.name, () =>
        requestJson(context, asset.url, { method: "DELETE" }),
      )
      await sleep(500)
      continue
    }
    if (asset) {
      const wait = delayFor(attempt)
      console.warn("… " + expected.name + " 还在服务端处理（" + describeExisting(asset) + "），" + wait + " ms 后核对")
      await sleep(wait)
      continue
    }
    try {
      await uploadAssetOnce(context, release, expected)
      console.log("✓ [" + index + "/" + total + "] 已上传 " + expected.name + "（" + expected.size + " 字节）")
      return "uploaded"
    } catch (error) {
      const status = error?.status
      // A timed-out upload may already be on the server.  The next iteration
      // lists assets before doing anything else and skips it if the digest matches.
      if (status && status !== 408 && status !== 429 && (status < 500 || status === 422)) throw error
      if (attempt === UPLOAD_ATTEMPTS) throw error
      const delay = delayFor(attempt)
      console.warn("⚠ 上传 " + expected.name + " 第 " + attempt + "/" + UPLOAD_ATTEMPTS + " 次失败：" + errorText(error) + "；" + delay + " ms 后核对并重试")
      await sleep(delay)
    }
  }
  throw new Error(expected.name + " 在 " + UPLOAD_ATTEMPTS + " 次尝试后仍未上传成功。")
}

async function verifyAssets(context, releaseId, expectedAssets) {
  for (let attempt = 1; attempt <= VERIFY_ATTEMPTS; attempt += 1) {
    const assets = await listAssets(context, releaseId)
    const missing = expectedAssets.filter((expected) => !assets.some((asset) => matchesAsset(asset, expected)))
    if (missing.length === 0) {
      console.log("✓ 已核对 " + expectedAssets.length + " 个资产的大小与 SHA-256")
      return
    }
    const details = missing.map((expected) => {
      const asset = assets.find((candidate) => candidate.name === expected.name)
      return expected.name + "（" + (asset ? describeExisting(asset) : "未出现在资产列表") + "）"
    })
    if (attempt === VERIFY_ATTEMPTS) throw new Error("上传后核对失败：" + details.join("；"))
    const wait = delayFor(attempt)
    console.warn("上传后核对等待 GitHub 收敛（" + details.join("；") + "），" + wait + " ms 后重试")
    await sleep(wait)
  }
  throw new Error("上传后核对失败。")
}

async function uploadFiles(context, releaseId, assets) {
  const expectedAssets = assets.map((asset) => fileExpected(asset.path, asset.name))
  const names = new Set()
  for (const expected of expectedAssets) {
    if (names.has(expected.name)) throw new Error("上传列表有重名文件：" + expected.name)
    names.add(expected.name)
  }
  const release = await getRelease(context, releaseId)
  if (release.draft !== true) {
    throw new Error("Release #" + releaseId + " 不是草稿，拒绝修改。")
  }
  for (let index = 0; index < expectedAssets.length; index += 1) {
    await ensureAsset(context, release, expectedAssets[index], index + 1, expectedAssets.length)
  }
  await verifyAssets(context, releaseId, expectedAssets)
  console.log("Release " + (release.tag_name || "#" + releaseId) + " 的本批 " + expectedAssets.length + " 个资产已确认。")
  return expectedAssets
}

export function expectedAssetsForBuild({ version, platform, arch, target, root }) {
  const bundleRoot = resolve(root, "src-tauri", "target", target, "release", "bundle")
  const asset = (path, name = basename(path)) => ({ path, name })
  if (platform === "macos") {
    const fileArch = arch === "arm64" || arch === "aarch64" ? "aarch64" : arch === "x64" || arch === "x86_64" ? "x64" : null
    if (!fileArch) throw new Error("未知 macOS 架构：" + arch)
    const prefix = "vv_" + version + "_" + fileArch
    return [
      asset(resolve(bundleRoot, "dmg", prefix + ".dmg")),
      // Tauri names the macOS updater archive vv.app.tar.gz without version or
      // arch. tauri-action used to rename it on upload; keep that release name
      // here while reading the file from the path Tauri actually writes.
      asset(resolve(bundleRoot, "macos", "vv.app.tar.gz"), prefix + ".app.tar.gz"),
      asset(resolve(bundleRoot, "macos", "vv.app.tar.gz.sig"), prefix + ".app.tar.gz.sig"),
    ]
  }
  if (platform === "windows") {
    if (arch !== "x64" && arch !== "x86_64") throw new Error("未知 Windows 架构：" + arch)
    const prefix = "vv_" + version + "_x64"
    return [
      asset(resolve(bundleRoot, "nsis", prefix + "-setup.exe")),
      asset(resolve(bundleRoot, "nsis", prefix + "-setup.exe.sig")),
      asset(resolve(bundleRoot, "msi", prefix + "_en-US.msi")),
      asset(resolve(bundleRoot, "msi", prefix + "_en-US.msi.sig")),
    ]
  }
  throw new Error("未知平台：" + platform)
}

const ARCHIVE_NAMES = (version) => ({
  arm64Tar: "vv_" + version + "_aarch64.app.tar.gz",
  arm64Sig: "vv_" + version + "_aarch64.app.tar.gz.sig",
  x64Tar: "vv_" + version + "_x64.app.tar.gz",
  x64Sig: "vv_" + version + "_x64.app.tar.gz.sig",
  exe: "vv_" + version + "_x64-setup.exe",
  exeSig: "vv_" + version + "_x64-setup.exe.sig",
  msi: "vv_" + version + "_x64_en-US.msi",
  msiSig: "vv_" + version + "_x64_en-US.msi.sig",
})

function requireUploadedAsset(assets, name) {
  const matches = assets.filter((asset) => asset.name === name)
  if (matches.length !== 1) throw new Error("Release 中应当恰好有一个 " + name + "，实际 " + matches.length + " 个。")
  if (matches[0].state !== "uploaded") throw new Error("资产 " + name + " 尚未上传完成。")
  if (!matches[0].url) throw new Error("资产 " + name + " 缺少 API URL。")
  return matches[0]
}

function validateSignature(text, name) {
  const compact = text.replace(/\s+/g, "")
  if (compact.length < 40 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
    throw new Error(name + " 不是有效的 base64 签名。")
  }
}

async function downloadSignature(context, asset) {
  const text = await retry("读取签名 " + asset.name, async () => {
    let response
    try {
      response = await fetch(asset.url, {
        headers: headers(context, { accept: "application/octet-stream" }),
        redirect: "follow",
        signal: AbortSignal.timeout(context.requestTimeoutMs),
      })
    } catch (error) {
      throw new Error("请求签名失败：" + errorText(error), { cause: error })
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => "")
      throw httpError(response.status, detail, response.statusText)
    }
    return Buffer.from(await response.arrayBuffer()).toString("utf8")
  })
  validateSignature(text, asset.name)
  return text
}

// Build the same seven platform entries that tauri-action's updater JSON
// generator produces for this project (updaterJsonPreferNsis: true).
export function buildUpdaterManifest({ version, assets, signatures, pubDate = new Date().toISOString(), notes = "" }) {
  const names = ARCHIVE_NAMES(version)
  const url = (name) => requireUploadedAsset(assets, name).url
  for (const name of Object.values(names)) requireUploadedAsset(assets, name)
  for (const [name, text] of Object.entries(signatures)) validateSignature(text, name)

  const arm = { signature: signatures[names.arm64Sig], url: url(names.arm64Tar) }
  const x64 = { signature: signatures[names.x64Sig], url: url(names.x64Tar) }
  const exe = { signature: signatures[names.exeSig], url: url(names.exe) }
  const msi = { signature: signatures[names.msiSig], url: url(names.msi) }
  return {
    version,
    notes,
    pub_date: pubDate,
    platforms: {
      "darwin-aarch64": { ...arm },
      "darwin-aarch64-app": { ...arm },
      "darwin-x86_64": { ...x64 },
      "darwin-x86_64-app": { ...x64 },
      "windows-x86_64": { ...exe },
      "windows-x86_64-nsis": { ...exe },
      "windows-x86_64-msi": { ...msi },
    },
  }
}

export function releaseNotesFromFile(path) {
  if (!path || !existsSync(path)) return ""
  return readFileSync(path, "utf8").replace(/^\uFEFF/, "")
}

async function makeManifest(context, releaseId, version, notes = "") {
  const assets = await listAssets(context, releaseId)
  const names = ARCHIVE_NAMES(version)
  const signatures = {}
  for (const name of [names.arm64Sig, names.x64Sig, names.exeSig, names.msiSig]) {
    signatures[name] = await downloadSignature(context, requireUploadedAsset(assets, name))
  }
  // Also require the installers before any manifest is written; these are the
  // same ten build assets that the publish job validates.
  for (const name of Object.values(ARCHIVE_NAMES(version))) requireUploadedAsset(assets, name)
  return buildUpdaterManifest({ version, assets, signatures, notes })
}

function requiredOption(values, name, fallback) {
  const value = values[name] ?? fallback
  if (value === undefined || value === null || String(value).trim() === "") {
    throw new Error("缺少 --" + name + "。\n" + HELP)
  }
  return String(value)
}

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      "release-id": { type: "string" },
      repo: { type: "string" },
      version: { type: "string" },
      platform: { type: "string" },
      arch: { type: "string" },
      target: { type: "string" },
      root: { type: "string" },
      output: { type: "string" },
      "notes-file": { type: "string" },
      file: { type: "string", multiple: true },
    },
  })
  const command = positionals[0]
  if (values.help || !command) {
    console.log(HELP)
    return
  }
  const context = createContext(values)
  if (command === "upload") {
    const releaseId = parseReleaseId(values["release-id"] ?? process.env.RELEASE_ID)
    const version = requiredOption(values, "version", process.env.RELEASE_VERSION || process.env.VERSION)
    const platform = requiredOption(values, "platform", process.env.RELEASE_PLATFORM)
    const arch = requiredOption(values, "arch", process.env.RELEASE_ARCH)
    const target = requiredOption(values, "target", process.env.RELEASE_TARGET)
    const assets = expectedAssetsForBuild({ version, platform, arch, target, root: values.root || process.cwd() })
    const missing = assets.filter((asset) => !existsSync(asset.path))
    if (missing.length > 0) {
      throw new Error("找不到本次构建产物：\n" + missing.map((asset) => "  " + asset.path).join("\n"))
    }
    console.log("准备上传 " + platform + "/" + arch + "（" + assets.map((asset) => relative(process.cwd(), asset.path)).join("、") + "）")
    await uploadFiles(context, releaseId, assets)
    return
  }
  if (command === "upload-files") {
    const releaseId = parseReleaseId(values["release-id"] ?? process.env.RELEASE_ID)
    const files = values.file
    if (!files || files.length === 0) throw new Error("至少传一个 --file。\n" + HELP)
    for (const file of files) {
      if (!existsSync(file)) throw new Error("要上传的文件不存在：" + file)
    }
    await uploadFiles(context, releaseId, files.map((path) => ({ path })))
    return
  }
  if (command === "manifest") {
    const releaseId = parseReleaseId(values["release-id"] ?? process.env.RELEASE_ID)
    const version = requiredOption(values, "version", process.env.RELEASE_VERSION || process.env.VERSION)
    const output = requiredOption(values, "output")
    const notes = releaseNotesFromFile(values["notes-file"])
    const manifest = await makeManifest(context, releaseId, version, notes)
    mkdirSync(dirname(resolve(output)), { recursive: true })
    writeFileSync(output, JSON.stringify(manifest, null, 2))
    console.log("已生成 " + output + "（VV " + version + "，" + Object.keys(manifest.platforms).length + " 个平台条目，" + (notes.trim() ? "含更新说明" : "无更新说明") + "）")
    return
  }
  throw new Error("未知命令 " + command + "。\n" + HELP)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error("error: " + errorText(error))
    process.exitCode = 1
  })
}
