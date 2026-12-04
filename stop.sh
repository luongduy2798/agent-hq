#!/bin/bash
# Tạm dừng hệ thống: dispatcher không giao task mới (state/paused), đóng planner và mọi worker.
# Task đang chạy dở được trả về Resume (làm tiếp từ phiên cũ) hoặc Ready, để start.sh chạy lại.
HQ="$(cd "$(dirname "$0")" && pwd)"
source "$HQ/lib/common.sh"
export AHQ_ACTOR=dispatcher

touch "$HQ/state/paused"
log "Tạm dừng (stop.sh)"
echo "Đã tạm dừng dispatcher: không giao task mới cho tới khi Start."

for key in $(tmux list-windows -t workers -F '#W' 2>/dev/null | grep -E '^T-[0-9]+$'); do
  page=$(get_task "$key" 2>/dev/null) || continue
  [ "$(printf '%s' "$page" | prop status)" = "In progress" ] || continue
  if [ -n "$(printf '%s' "$page" | prop session_id)" ]; then to=Resume; else to=Ready; fi
  set_status "$key" "$to" "In progress" 2>/dev/null && echo "$key: In progress -> $to" && log "$key dừng giữa chừng -> $to"
done

tmux kill-session -t planner 2>/dev/null && echo "Đã dừng planner"
tmux kill-session -t workers 2>/dev/null && echo "Đã dừng workers"
exit 0
