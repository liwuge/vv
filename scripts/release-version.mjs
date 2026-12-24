#!/usr/bin/env node
// Print the VV release version after confirming every manifest agrees.
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const readJson = (path) => JSON.parse(readFileSync(resolve(root, path), "utf8"))

const packageVersion = readJson("package.json").version
const tauriVersion = readJson("src-tauri/tauri.conf.json").version
const cargo = readFileSync(resolve(root, "src-tauri/Cargo.toml"), "utf8")
const cargoVersion = cargo.match(/^version = "([^"]+)"/m)?.[1]
const lock = readFileSync(resolve(root, "src-tauri/Cargo.lock"), "utf8")
const lockEntries = [...lock.matchAll(/^\[\[package\]\]\nname = "vv"\nversion = "([^"]+)"/gm)]
const lockVersion = lockEntries.length === 1 ? lockEntries[0][1] : null

const versions = {
  "package.json": packageVersion,
  "src-tauri/tauri.conf.json": tauriVersion,
  "src-tauri/Cargo.toml": cargoVersion,
  "src-tauri/Cargo.lock": lockVersion,
}
const missing = Object.entries(versions).filter(([, value]) => value !== packageVersion)
if (missing.length > 0) {
  throw new Error(
    "VV version mismatch: " +
    missing.map(([path, value]) => `${path}=${value ?? "missing"}`).join(", ") +
    ` (expected ${packageVersion})`
  )
}
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(packageVersion)) {
  throw new Error(`Invalid VV version: ${packageVersion}`)
}
process.stdout.write(`${packageVersion}\n`)
