#!/bin/bash
# Dừng planner và toàn bộ worker. Task đang chạy dở sẽ ở trạng thái In progress:
# chuyển về Ready (làm lại) hoặc Resume (làm tiếp) bằng ahq status khi chạy lại.
tmux kill-session -t planner 2>/dev/null && echo "Đã dừng planner"
tmux kill-session -t workers 2>/dev/null && echo "Đã dừng workers"
