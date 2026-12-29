#!/bin/bash
# Board chạy ngay trên máy này: tác vụ nền "board", dữ liệu và cấu hình ở state/board/. App gọi file này.
# Dùng: board-local.sh install CHƯƠNG_TRÌNH_NODE | restart | remove | run CHƯƠNG_TRÌNH_NODE
# CHƯƠNG_TRÌNH_NODE: node từ bản 24.16, hoặc chính app Agent HQ (Electron chạy được như Node)
HQ="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$HQ/state/board"
if [ "$1" = run ]; then
  cd "$DIR/app" || exit 1
  export ELECTRON_RUN_AS_NODE=1 NODE_ENV=production ENV_FILE="$DIR/.env"
  exec "$2" server.mjs
fi
# Không nạp common.sh: người mới cài chọn board trước khi có config.env
[ -f "$HQ/state/env.sh" ] && source "$HQ/state/env.sh"
source "$HQ/lib/os.sh"
mkdir -p "$HQ/logs"
case "$1" in
  install) svc_install board --keep --log "$HQ/logs/board.log" -- /bin/bash "$HQ/lib/board-local.sh" run "$2" ;;
  restart) svc_restart board ;;
  remove)  svc_remove board ;;
  *) echo "Dùng: board-local.sh install NODE | restart | remove" >&2; exit 1 ;;
esac
