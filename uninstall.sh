#!/bin/bash
# Gỡ launchd, dừng planner/workers, xóa skill agent-* khỏi ~/.claude/skills.
# Không xóa task trên board, kế hoạch, log hay cấu hình trong thư mục này.
HQ="$(cd "$(dirname "$0")" && pwd)"
LA="$HOME/Library/LaunchAgents"
for n in dispatcher start; do
  launchctl bootout "gui/$(id -u)" "$LA/com.agenthq.$n.plist" 2>/dev/null
  rm -f "$LA/com.agenthq.$n.plist"
done
"$HQ/stop.sh"
# Hai tmux server (launchd giữ luôn chạy): gỡ sau stop.sh, khi task đang chạy đã được trả về Resume
for n in tmux-planner tmux-workers; do
  launchctl bootout "gui/$(id -u)/com.agenthq.$n" 2>/dev/null
  rm -f "$LA/com.agenthq.$n.plist"
done
for d in "$HQ"/skills/*/; do rm -rf "$HOME/.claude/skills/$(basename "$d")"; done
echo "Đã gỡ. Worktree còn lại xem bằng: git -C <repo> worktree list"
