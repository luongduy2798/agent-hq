#!/bin/bash
# Mở phiên tmux "planner" (mỗi dự án một cửa sổ) và "workers" nếu chưa có.
# Chạy lại an toàn; launchd gọi khi đăng nhập Mac.
HQ="$(cd "$(dirname "$0")" && pwd)"
source "$HQ/lib/common.sh"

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

echo "Planner: tmux attach -t planner (mỗi dự án một cửa sổ, Ctrl+B rồi số để chuyển)"
echo "Worker:  tmux attach -t workers"
