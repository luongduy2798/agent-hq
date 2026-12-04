#!/bin/bash
# Dispatcher: launchd chạy mỗi DISPATCH_INTERVAL giây. Không dùng model AI.
#  1. Mở khóa task Waiting khi các task phụ thuộc đã Done
#  2. Báo Telegram nếu câu hỏi chờ quá lâu chưa ai xử lý
#  3. Chạy worker cho task Resume rồi Ready (tối đa MAX_WORKERS)
#  4. Dọn worktree (và nhánh task đã ghép vào epic) của task Done/Cancelled
# Được gọi bởi launchd và bởi kick (ngay khi task đổi trạng thái).
HQ="$(cd "$(dirname "$0")" && pwd)"
source "$HQ/lib/common.sh"
[ -n "$AHQ_URL" ] || { log "Chưa có AHQ_URL"; exit 0; }
export AHQ_ACTOR=dispatcher

LOCK="$HQ/state/dispatch.lock"
AGAIN="$HQ/state/dispatch.again"
find "$HQ/state" -maxdepth 1 -name dispatch.lock -mmin +15 -exec rmdir {} \; 2>/dev/null
# Lượt khác đang chạy: để lại cờ, lượt đó sẽ chạy thêm một vòng khi xong
mkdir "$LOCK" 2>/dev/null || { touch "$AGAIN"; exit 0; }
trap 'rmdir "$LOCK" 2>/dev/null' EXIT

for round in 1 2 3; do
rm -f "$AGAIN"

WS="workers"
tmux has-session -t "$WS" 2>/dev/null || \
  tmux new-session -d -s "$WS" -n home "echo 'Phiên worker. Ctrl+B rồi số để xem từng worker.'; while true; do sleep 3600; done"

running() { tmux list-windows -t "$WS" -F '#W' 2>/dev/null | grep -c '^T-' ; }
has_window() { tmux list-windows -t "$WS" -F '#W' 2>/dev/null | grep -qx "$1"; }

# deps_done TASK_JSON -> 0 nếu mọi task trong blocked_by đã Done (board tính sẵn)
deps_done() { [ "$(printf '%s' "$1" | jq -r '.deps_done')" = "true" ]; }

# 1. Mở khóa task Waiting
query_status Waiting | jq -r '.[] | select(.deps_done) | .id' | while IFS= read -r id; do
  set_status "$id" Ready Waiting && log "$(task_key "$id") Waiting -> Ready"
done

# 2. Câu hỏi chờ quá lâu
query_status "Needs approval" | jq -r --argjson m "${ESCALATE_AFTER_MIN:-30}" '
  .[] | select(.escalated | not) | select(.question_at != null)
      | select((now - (.question_at | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601)) > ($m * 60))
      | .id' | while IFS= read -r id; do
  ahq escalate "$id" "Câu hỏi đã chờ hơn ${ESCALATE_AFTER_MIN:-30} phút mà planner chưa xử lý." >/dev/null \
    && log "$(task_key "$id") escalated"
done

# 3. Chạy worker
launch() { # launch ID MODE TRẠNG_THÁI_HIỆN_TẠI
  local id="$1" mode="$2" from="$3" key
  key=$(task_key "$id")
  has_window "$key" && return 0
  # Nhận task có điều kiện: nếu trạng thái vừa bị đổi ở nơi khác (web, planner) thì bỏ qua
  set_status "$id" "In progress" "$from" 2>/dev/null || { log "$key bỏ qua: trạng thái đã đổi"; return 1; }
  tmux new-window -d -t "$WS:" -n "$key" "$(printf '%q ' "$HQ/worker-run.sh" "$id" "$mode")"
  log "$key bắt đầu ($mode)"
}

for st in Resume Ready; do
  slots=$(( ${MAX_WORKERS:-3} - $(running) ))
  [ "$slots" -le 0 ] && break
  query_status "$st" | jq -c '.[]' | while IFS= read -r page; do
    [ "$(( ${MAX_WORKERS:-3} - $(running) ))" -le 0 ] && break
    id=$(printf '%s' "$page" | jq -r '.id')
    if [ "$st" = "Ready" ] && ! deps_done "$page"; then
      set_status "$id" Waiting Ready && log "$(task_key "$id") còn phụ thuộc -> Waiting"
      continue
    fi
    if [ "$st" = "Resume" ]; then launch "$id" resume Resume; else launch "$id" new Ready; fi
  done
done

# 4. Dọn worktree
for f in "$HQ"/state/T-*.id; do
  [ -e "$f" ] || continue
  key=$(basename "$f" .id)
  has_window "$key" && continue
  id=$(cat "$f")
  page=$(get_task "$id") || continue
  s=$(printf '%s' "$page" | prop status)
  case "$s" in
    Done|Cancelled)
      p=$(printf '%s' "$page" | prop project)
      if project_names | grep -qx "${p:-$(project_names | head -n1)}"; then
        load_project "$p"
        br=$(printf '%s' "$page" | prop branch)
        ep=$(printf '%s' "$page" | prop epic)
        if repo_lock; then
          [ -d "$HQ/worktrees/$key" ] && git -C "$REPO_DIR" worktree remove --force "$HQ/worktrees/$key" 2>/dev/null
          # Nhánh task đã squash vào epic thì xóa. Task không có epic: giữ nhánh (đó là kết quả).
          if [ -n "$ep" ] && [ -n "$br" ] && [ "$s" = Done ]; then
            git -C "$REPO_DIR" branch -D -q "$br" 2>/dev/null
          fi
          repo_unlock
        fi
      fi
      rm -f "$f"; log "$key dọn worktree ($s)" ;;
  esac
done
for p in $(project_names); do
  load_project "$p"; git -C "$REPO_DIR" worktree prune 2>/dev/null
done

[ -f "$AGAIN" ] || break
done
exit 0
