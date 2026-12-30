#!/bin/bash
# Board chạy ngay trên máy này: tác vụ nền "board", dữ liệu và cấu hình ở state/board/. App gọi file này.
# Dùng: board-local.sh install NODE | restart | remove | run NODE | backup NODE TỪ TỚI | node
# NODE: node từ bản 24.16, hoặc trên macOS là chính app Agent HQ (Electron chạy được như Node)
# node: in ra đường dẫn Node dùng được cho board (Linux, WSL), chưa có thì tải về state/node
HQ="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$HQ/state/board"
if [ "$1" = run ]; then
  cd "$DIR/app" || exit 1
  export ELECTRON_RUN_AS_NODE=1 NODE_ENV=production ENV_FILE="$DIR/.env"
  exec "$2" server.mjs
fi
if [ "$1" = backup ]; then
  export ELECTRON_RUN_AS_NODE=1
  exec "$2" -e 'const { DatabaseSync } = require("node:sqlite");
const [from, to] = process.argv.slice(1);
new DatabaseSync(from).exec("VACUUM INTO " + "\x27" + to.replaceAll("\x27", "\x27\x27") + "\x27");' "$3" "$4"
fi
# Board cần node:sqlite của Node 24.16 trở lên
node_ok() { "$1" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 24 || (a === 24 && b >= 16) ? 0 : 1)' 2>/dev/null; }
if [ "$1" = node ]; then
  for n in "$HQ/state/node/node" "$(command -v node)"; do [ -x "$n" ] && node_ok "$n" && { echo "$n"; exit 0; }; done
  case "$(uname -m)" in x86_64|amd64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) echo "Chưa có Node cho máy $(uname -m)"; exit 1 ;; esac
  base="${AHQ_NODE_MIRROR:-https://nodejs.org/dist}/latest-v24.x"
  mkdir -p "$HQ/state/node"; tmp=$(mktemp -d "$HQ/state/node/tai.XXXXXX") || exit 1
  trap 'rm -rf "${tmp:?}"' EXIT
  curl -fsSL --retry 3 --max-time 60 "$base/SHASUMS256.txt" -o "$tmp/sums" || { echo "Không tải được Node, kiểm tra mạng"; exit 1; }
  read -r sum file < <(grep -E " node-v[0-9.]+-linux-$arch\.tar\.gz$" "$tmp/sums")
  [ -n "$file" ] || { echo "Không thấy Node cho linux-$arch"; exit 1; }
  curl -fsSL --retry 3 --max-time 540 "$base/$file" -o "$tmp/node.tar.gz" || { echo "Không tải được $file"; exit 1; }
  [ "$(sha256sum "$tmp/node.tar.gz" | cut -d' ' -f1)" = "$sum" ] || { echo "$file tải về không khớp mã SHA-256"; exit 1; }
  tar -xzf "$tmp/node.tar.gz" -C "$tmp" --strip-components=2 "${file%.tar.gz}/bin/node" && node_ok "$tmp/node" || { echo "Node tải về không chạy được"; exit 1; }
  mv -f "$tmp/node" "$HQ/state/node/node" && echo "$HQ/state/node/node"
  exit
fi
# Không nạp common.sh: người mới cài chọn board trước khi có config.env
[ -f "$HQ/state/env.sh" ] && source "$HQ/state/env.sh"
source "$HQ/lib/os.sh"
mkdir -p "$HQ/logs"
case "$1" in
  install) svc_install board --keep --log "$HQ/logs/board.log" -- /bin/bash "$HQ/lib/board-local.sh" run "$2" ;;
  restart) svc_restart board ;;
  remove)  svc_remove board ;;
  *) echo "Dùng: board-local.sh install NODE | restart | remove | node" >&2; exit 1 ;;
esac
