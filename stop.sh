#!/bin/bash
# Tạm dừng hệ thống: dispatcher không giao task mới (state/paused), đóng planner và mọi worker.
# Task đang chạy dở được trả về Resume (làm tiếp từ phiên cũ) hoặc Ready, để start.sh chạy lại.
HQ="$(cd "$(dirname "$0")" && pwd)"
source "$HQ/lib/common.sh"
export AHQ_ACTOR=dispatcher

touch "$HQ/state/paused"
log "Tạm dừng (stop.sh)"
echo "Đã tạm dừng dispatcher: không giao task mới cho tới khi Start."

for key in $(worker_windows | grep -E '^T-[0-9]+$'); do
  page=$(get_task "$key" 2>/dev/null) || continue
  [ "$(printf '%s' "$page" | prop status)" = "In progress" ] || continue
  if [ -n "$(printf '%s' "$page" | prop session_id)" ]; then to=Resume; else to=Ready; fi
  set_status "$key" "$to" "In progress" 2>/dev/null && echo "$key: In progress -> $to" && log "$key dừng giữa chừng -> $to"
done

tmux_p kill-session -t planner 2>/dev/null && echo "Đã dừng planner"
tmux_w kill-session -t workers 2>/dev/null && echo "Đã dừng workers"
# tmux cũ (socket mặc định, trước khi tách planner và worker): dọn luôn nếu còn
if [ -z "$AHQ_NS" ]; then
  tmux -L default kill-session -t planner 2>/dev/null && echo "Đã dừng planner (tmux cũ)"
  tmux -L default kill-session -t workers 2>/dev/null && echo "Đã dừng workers (tmux cũ)"
fi
exit 0
