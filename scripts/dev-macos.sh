#!/usr/bin/env bash
# Launch VV in Tauri development mode — including from WebStorm's Run button.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_DIR"

# GUI-launched IDEs often do not read ~/.zshrc, so restore common tool paths.
shopt -s nullglob
NODE_BINS=("$HOME/.nvm/versions/node"/*/bin)
if ((${#NODE_BINS[@]})); then
  # Pick the newest installed NVM Node (v24 beats v9, unlike a plain sort).
  NODE_BIN="$(printf '%s\n' "${NODE_BINS[@]}" | sort -V | tail -n 1)"
  PATH="$NODE_BIN:$PATH"
fi
for dir in \
  "$HOME/.local/share/pnpm" \
  "$HOME/Library/pnpm" \
  "$HOME/.volta/bin" \
  "$HOME/.cargo/bin" \
  /opt/homebrew/bin \
  /usr/local/bin; do
  if [[ -d "$dir" ]]; then
    PATH="$dir:$PATH"
  fi
done
export PATH

if ! command -v node >/dev/null 2>&1; then
  echo "未找到 Node.js。请安装 Node.js 22.13 或更新版本，然后重新运行。" >&2
  exit 127
fi
if ! command -v cargo >/dev/null 2>&1; then
  echo "未找到 Rust/Cargo。请先按 README 安装 Rust 工具链，然后重新运行。" >&2
  exit 127
fi
if ! command -v corepack >/dev/null 2>&1; then
  echo "未找到 Corepack。请使用 Node.js 官方发行版，或启用 Corepack 后重试。" >&2
  exit 127
fi

if [[ ! -d node_modules ]]; then
  echo "首次启动：正在安装前端依赖…"
  corepack pnpm install --frozen-lockfile
fi

echo "VV 桌面开发模式：Vite http://127.0.0.1:1420 + Tauri 原生窗口"
echo "项目目录：$PROJECT_DIR"
exec corepack pnpm dev:tauri
