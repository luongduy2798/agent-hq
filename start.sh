#!/bin/bash
# Mở phiên tmux "planner" (mỗi dự án một cửa sổ) và "workers" nếu chưa có.
# Chạy lại an toàn; launchd gọi khi đăng nhập Mac (tham số "login").
# Bỏ trạng thái tạm dừng (state/paused) do stop.sh đặt, rồi cho dispatcher chạy ngay.
# Khi đăng nhập mà hệ thống đang tạm dừng thì giữ nguyên, không tự mở lại.
HQ="$(cd "$(dirname "$0")" && pwd)"
source "$HQ/lib/common.sh"

if [ -f "$HQ/state/paused" ]; then
  [ "$1" = login ] && { echo "Đang tạm dừng (state/paused): không tự mở khi đăng nhập"; exit 0; }
  rm -f "$HQ/state/paused"
  log "Tiếp tục chạy (start.sh)"
fi

for p in $(project_names); do
  if ! tmux has-session -t planner 2>/dev/null; then
    tmux new-session -d -s planner -n "$p" "$(printf '%q ' "$HQ/planner-loop.sh" "$p")"
  elif ! tmux list-windows -t planner -F '#W' | grep -qx "$p"; then
    tmux new-window -d -t planner: -n "$p" "$(printf '%q ' "$HQ/planner-loop.sh" "$p")"
  fi
done

tmux has-session -t workers 2>/dev/null || \
  tmux new-session -d -s workers -n home "echo 'Phiên worker: Ctrl+B rồi số để xem từng worker.'; while true; do sleep 3600; done"

# Giữ Mac không ngủ khi tắt màn hình
tmux list-windows -t workers -F '#W' | grep -qx awake || \
  tmux new-window -d -t workers: -n awake "caffeinate -is"

kick 1
echo "Đã chạy. Dispatcher sẽ giao task Ready ngay."
echo "Planner: tmux attach -t planner (mỗi dự án một cửa sổ, Ctrl+B rồi số để chuyển)"
echo "Worker:  tmux attach -t workers"
