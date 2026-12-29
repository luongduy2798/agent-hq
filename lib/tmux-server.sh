#!/bin/bash
# Chạy một tmux server của agent-hq dưới tác vụ launchd riêng (com.agenthq.tmux-planner, com.agenthq.tmux-workers,
# tạo bởi ensure_tmux_server trong lib/common.sh). launchd giữ tác vụ luôn chạy: server bị giết (vd macOS Force Quit app
# mà worker chạy, kéo theo cả server) thì launchd mở lại sau vài giây, và script này mở lại phiên planner hoặc workers
# ngay, trừ khi hệ thống đang tạm dừng (state/paused).
# Dùng: tmux-server.sh planner|workers ĐƯỜNG_DẪN_TMUX
HQ="$(cd "$(dirname "$0")/.." && pwd)"
source "$HQ/lib/common.sh"
NAME="$1"; TM="${2:-tmux}"
case "$NAME" in planner|workers) ;; *) echo "Dùng: tmux-server.sh planner|workers" >&2; exit 1 ;; esac
SOCK=$(tmux_sock "$NAME")
# Server khác đang giữ socket này (vd tạo trước khi có tác vụ launchd): để nguyên, thử lại sau
if "$TM" -L "$SOCK" list-sessions >/dev/null 2>&1; then
  echo "[$(date '+%F %T')] socket $SOCK đang có server khác, thử lại sau 60 giây"; sleep 60; exit 1
fi
"$TM" -L "$SOCK" -D &
SRV=$!
for _ in $(seq 1 50); do "$TM" -L "$SOCK" list-sessions >/dev/null 2>&1 && break; sleep 0.1; done
if [ ! -f "$HQ/state/paused" ]; then
  if [ "$NAME" = planner ]; then
    sync_planner_windows --create >/dev/null && log "tmux planner (launchd) khởi động: mở planner"
  else
    ensure_workers && log "tmux workers (launchd) khởi động: mở phiên workers"
    kick 3
  fi
fi
wait "$SRV"
