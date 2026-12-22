#!/usr/bin/env node
// Publish the static dist-pages/ output to the orphan gh-pages branch.
// GitHub Pages is configured as: Deploy from a branch -> gh-pages -> / (root).
// Run after `node scripts/build-pages.mjs`, or use `corepack pnpm deploy:pages`.
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const pagesDir = join(root, "dist-pages")
if (!existsSync(join(pagesDir, "index.html"))) {
  throw new Error("dist-pages/index.html is missing. Run `corepack pnpm build:pages` first.")
}

function gitOutput(args, cwd = root) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
}

let remote = process.env.PAGES_REMOTE_URL?.trim()
if (!remote) {
  try {
    remote = gitOutput(["remote", "get-url", "origin"])
  } catch {
    throw new Error("No git `origin` remote found. Add one or set PAGES_REMOTE_URL.")
  }
}
if (!remote) throw new Error("Could not determine the remote to publish to.")

let name = "VV Pages"
let email = "vv-pages@users.noreply.github.com"
try { name = gitOutput(["config", "user.name"]) || name } catch {}
try { email = gitOutput(["config", "user.email"]) || email } catch {}

// Generated output is published as a fresh orphan commit. This avoids mixing
// built assets into main; force-pushing the generated branch is intentional.
const work = mkdtempSync(join(tmpdir(), "vv-gh-pages-"))
try {
  cpSync(pagesDir, work, { recursive: true })
  execFileSync("git", ["init", "--quiet", "--initial-branch=gh-pages"], { cwd: work, stdio: "inherit" })
  execFileSync("git", ["add", "-A"], { cwd: work, stdio: "inherit" })
  execFileSync("git", ["-c", `user.name=${name}`, "-c", `user.email=${email}`, "commit", "--quiet", "-m", `deploy: publish VV website and hosted demo (${new Date().toISOString()})`], { cwd: work, stdio: "inherit" })
  execFileSync("git", ["push", "--force", remote, "gh-pages"], { cwd: work, stdio: "inherit" })
  console.log("Published dist-pages/ to the gh-pages branch.")
} finally {
  rmSync(work, { recursive: true, force: true })
}
