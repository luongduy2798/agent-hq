#!/bin/bash
# Mở phiên tmux "planner" (mỗi dự án hoặc nhóm dự án một cửa sổ) và "workers" nếu chưa có, mỗi phiên một tmux server
# riêng (socket ahq-planner, ahq-workers).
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

# Mỗi planner một cửa sổ: dự án lẻ, hoặc nhóm dự án (groups.conf) dùng chung một planner
sync_planner_windows --create >/dev/null

# Phiên workers (kèm cửa sổ caffeinate giữ Mac không ngủ khi tắt màn hình), ở tmux server riêng với planner
ensure_workers || echo "Không mở được phiên workers (đang chạy start.sh từ trong tmux?)"

kick 1
echo "Đã chạy. Dispatcher sẽ giao task Ready ngay."
echo "Planner: tmux -L $AHQ_TMUX_P attach -t planner (mỗi dự án hoặc nhóm dự án một cửa sổ, Ctrl+B rồi số để chuyển)"
echo "Worker:  tmux -L $AHQ_TMUX_W attach -t workers"
