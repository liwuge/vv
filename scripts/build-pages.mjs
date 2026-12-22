#!/usr/bin/env node
// Build the GitHub Pages bundle:
//   /<repo>/       — official site (from site/)
//   /<repo>/demo/  — the VV browser demo (Vite build with VITE_VV_DEMO=1)
// Run: node scripts/build-pages.mjs
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const [owner, repoName] = (process.env.GITHUB_REPOSITORY || "huoshicang/vv").split("/")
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

// Fill the canonical / Open Graph URLs now that the deployment origin is known.
for (const name of ["index.html"]) {
  const file = join(pagesDir, name)
  if (existsSync(file)) {
    writeFileSync(file, readFileSync(file, "utf8").replaceAll("%SITE_URL%", siteUrl))
  }
}

console.log(`\n✓ GitHub Pages bundle ready: ${pagesDir}`)
console.log(`  Site: ${siteUrl}`)
console.log(`  Demo: ${siteUrl}demo/ (use a local server that mounts ${base} — see scripts/serve-pages.mjs)`)
console.log("  Preview locally: node scripts/serve-pages.mjs")
