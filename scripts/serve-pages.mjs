#!/usr/bin/env node
// Preview dist-pages under the same /<repo>/ path GitHub Pages uses.
//   node scripts/serve-pages.mjs  →  http://127.0.0.1:4180/vv/
import { createReadStream, existsSync, statSync } from "node:fs"
import { createServer } from "node:http"
import { dirname, extname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "dist-pages")
const [owner = "huoshicang", repoName = "vv"] = (process.env.GITHUB_REPOSITORY || "huoshicang/vv").split("/")
const isUserSite = repoName.toLowerCase() === `${owner.toLowerCase()}.github.io`
const base = isUserSite ? "/" : `/${repoName}/`
const port = Number(process.env.PORT || 4180)
const host = process.env.HOST || "127.0.0.1"

if (!existsSync(join(root, "index.html"))) {
  console.error("dist-pages is missing. Run `node scripts/build-pages.mjs` first.")
  process.exit(1)
}

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json",
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8", ...headers })
  res.end(body)
}

const server = createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Method Not Allowed", { allow: "GET, HEAD" })
  const requestUrl = new URL(req.url || "/", `http://${host}:${port}`)
  let pathname
  try {
    pathname = decodeURIComponent(requestUrl.pathname)
  } catch {
    return send(res, 400, "Bad Request")
  }
  if (pathname === "/") {
    res.writeHead(302, { location: base })
    return res.end()
  }
  if (!pathname.startsWith(base)) {
    return send(res, 404, `Not found. The site is served under ${base}.`)
  }
  const relativePath = pathname.slice(base.length)
  let file = resolve(root, relativePath)
  if (file !== root && !file.startsWith(root + sep)) return send(res, 403, "Forbidden")
  let stats
  try {
    stats = statSync(file)
  } catch {
    return send(res, 404, "Not found")
  }
  if (stats.isDirectory()) {
    if (!pathname.endsWith("/")) {
      res.writeHead(301, { location: pathname + "/" + requestUrl.search })
      return res.end()
    }
    file = join(file, "index.html")
    try {
      stats = statSync(file)
    } catch {
      return send(res, 404, "Not found")
    }
  }
  res.writeHead(200, {
    "content-type": contentTypes[extname(file).toLowerCase()] || "application/octet-stream",
    "content-length": stats.size,
    "cache-control": "no-store",
  })
  if (req.method === "HEAD") return res.end()
  createReadStream(file).pipe(res)
})

server.listen(port, host, () => {
  console.log(`VV Pages preview: http://${host}:${port}${base}`)
  console.log(`Demo:           http://${host}:${port}${base}demo/`)
})
