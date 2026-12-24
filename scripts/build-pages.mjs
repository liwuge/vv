#!/usr/bin/env node
// Build the GitHub Pages bundle:
//   /<repo>/       — official site (from site/)
//   /<repo>/demo/  — the VV browser demo (Vite build with VITE_VV_DEMO=1)
// Run: node scripts/build-pages.mjs
// The download card is filled from a PUBLISHED GitHub Release (never a draft):
//   VV_SITE_VERSION=0.1.7 node scripts/build-pages.mjs  # use a specific published version
// Without VV_SITE_VERSION the (possibly unreleased) version in package.json is used.
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const [owner, repoName] = (process.env.GITHUB_REPOSITORY || "liwuge/vv").split("/")
if (!owner || !repoName) throw new Error("GITHUB_REPOSITORY must look like owner/repo")
const isUserSite = repoName.toLowerCase() === `${owner.toLowerCase()}.github.io`
const base = isUserSite ? "/" : `/${repoName}/`
const demoBase = `${base}demo/`
const siteUrl = process.env.VV_SITE_URL || `https://${owner.toLowerCase()}.github.io${base}`
const siteDir = join(root, "site")
const demoDir = join(root, "dist")
const pagesDir = join(root, "dist-pages")

if (!existsSync(join(siteDir, "index.html"))) {
  throw new Error("site/index.html is missing — the official site source is required")
}

const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
const version = String(process.env.VV_SITE_VERSION || packageJson.version || "").trim().replace(/^v/, "")
if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error(`VV_SITE_VERSION or package.json version is not a valid semantic version: ${version}`)
}

const assetNames = {
  arm64: `vv_${version}_aarch64.dmg`,
  x64: `vv_${version}_x64.dmg`,
  win: `vv_${version}_x64-setup.exe`,
  msi: `vv_${version}_x64_en-US.msi`,
}

async function fetchPublishedRelease(version) {
  const endpoint = `https://api.github.com/repos/${owner}/${repoName}/releases/tags/v${version}`
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "vv-site-builder",
  }
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  if (token) headers.Authorization = `Bearer ${token}`
  let response
  try {
    response = await fetch(endpoint, { headers })
  } catch (error) {
    throw new Error(`Cannot reach the GitHub Releases API for v${version}: ${error.message}`, { cause: error })
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => "")
    const hint = response.status === 404
      ? "该版本尚未公开发布。请先通过 Release 工作流发布，或用 VV_SITE_VERSION 指定一个已发布版本。"
      : `GitHub Releases API returned ${response.status} ${response.statusText}.`
    throw new Error(`${hint} ${detail}`.trim())
  }
  const release = await response.json()
  if (release.tag_name !== `v${version}`) {
    throw new Error(`GitHub Releases API returned tag ${release.tag_name} instead of v${version}.`)
  }
  if (release.draft !== false) {
    throw new Error(`Release v${version} is still a draft. Draft assets are not public; wait for 发布 Release to finish.`)
  }
  if (release.prerelease === true) {
    throw new Error(`Release v${version} is a prerelease; the website only links to stable releases.`)
  }
  return release
}

const release = await fetchPublishedRelease(version)
const assetsByName = new Map()
for (const asset of release.assets || []) {
  if (assetsByName.has(asset.name)) {
    throw new Error(`Release v${version} has duplicate asset named ${asset.name}`)
  }
  assetsByName.set(asset.name, asset)
}

function releaseAsset(field, name) {
  const asset = assetsByName.get(name)
  if (!asset) {
    throw new Error(`Release v${version} is missing the installer asset ${name}; cannot build the download card.`)
  }
  if (asset.state !== "uploaded" || !Number.isInteger(asset.size) || asset.size <= 0) {
    throw new Error(`Release asset ${name} has no uploaded content (state=${asset.state}, size=${asset.size}).`)
  }
  if (typeof asset.digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(asset.digest)) {
    throw new Error(`Release asset ${name} has no valid SHA-256 digest (got ${asset.digest}).`)
  }
  return { name, size: `${(asset.size / 1024 / 1024).toFixed(1)} MB`, sha256: asset.digest.slice(7) }
}

const download = {
  arm64: releaseAsset("arm64", assetNames.arm64),
  x64: releaseAsset("x64", assetNames.x64),
  win: releaseAsset("win", assetNames.win),
  msi: releaseAsset("msi", assetNames.msi),
}

const siteTokens = {
  VV_VERSION: version,
  VV_SIZE_ARM64: download.arm64.size,
  VV_SIZE_X64: download.x64.size,
  VV_SIZE_WIN: download.win.size,
  VV_SIZE_MSI: download.msi.size,
  VV_SHA_ARM64: download.arm64.sha256,
  VV_SHA_X64: download.x64.sha256,
  VV_SHA_WIN: download.win.sha256,
}

let viteBin
try {
  viteBin = fileURLToPath(import.meta.resolve("vite/bin/vite.js"))
} catch {
  viteBin = join(root, "node_modules", "vite", "bin", "vite.js")
}
if (!existsSync(viteBin)) {
  throw new Error("Vite is not installed. Run `corepack pnpm install` first.")
}

rmSync(pagesDir, { recursive: true, force: true })
rmSync(demoDir, { recursive: true, force: true })

console.log(`\nBuilding the VV demo for ${demoBase} …`)
execFileSync(process.execPath, [viteBin, "build", "--config", "vite.config.ts"], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, VITE_VV_DEMO: "1", VV_BASE: demoBase },
})

mkdirSync(pagesDir, { recursive: true })
cpSync(demoDir, join(pagesDir, "demo"), { recursive: true })
cpSync(siteDir, pagesDir, { recursive: true })
writeFileSync(join(pagesDir, ".nojekyll"), "")

// Fill URLs, version, sizes and digests from the verified Release metadata.
const siteFile = join(pagesDir, "index.html")
let siteHtml = readFileSync(siteFile, "utf8").replaceAll("%SITE_URL%", siteUrl)
for (const [key, value] of Object.entries(siteTokens)) {
  siteHtml = siteHtml.replaceAll(`%${key}%`, value)
}
if (siteHtml.includes("%VV_") || siteHtml.includes("%SITE_URL%")) {
  throw new Error("site/index.html still contains unresolved template tokens after release substitution")
}
writeFileSync(siteFile, siteHtml)

console.log(`\n✓ GitHub Pages bundle ready: ${pagesDir}`)
console.log(`  Site: ${siteUrl}`)
console.log(`  Demo: ${siteUrl}demo/ (use a local server that mounts ${base} — see scripts/serve-pages.mjs)`)
console.log("  Preview locally: node scripts/serve-pages.mjs")
console.log(`  Release shown on the download card: v${version}`)
