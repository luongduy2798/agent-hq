#!/bin/bash
# Gỡ tác vụ nền, dừng planner/workers, xóa skill ahq-* khỏi ~/.claude/skills.
# Không xóa task trên board, kế hoạch, log hay cấu hình trong thư mục này.
HQ="$(cd "$(dirname "$0")" && pwd)"
source "$HQ/lib/common.sh"
for n in dispatcher start; do svc_remove "$n"; done
"$HQ/stop.sh"
# Hai tmux server (luôn chạy) và board trên máy: gỡ sau stop.sh, khi task đang chạy đã được trả về Resume
for n in tmux-planner tmux-workers board; do svc_remove "$n"; done
tmux_p kill-server 2>/dev/null; tmux_w kill-server 2>/dev/null   # Linux: gỡ tác vụ rồi server tmux trống vẫn còn
for d in "$HQ"/skills/*/; do rm -rf "$HOME/.claude/skills/$(basename "$d")"; done
echo "Đã gỡ. Dữ liệu còn ở $HQ (dữ liệu board trên máy: $HQ/state/board). Worktree còn lại xem bằng: git -C <repo> worktree list"
