#!/bin/bash
# Dispatcher: launchd chạy mỗi DISPATCH_INTERVAL giây. Không dùng model AI.
#  1. Mở khóa task Waiting khi các task phụ thuộc đã Done (phụ thuộc ở epic khác cùng repo: chờ epic đó merge)
#  2. Báo Telegram nếu câu hỏi chờ quá lâu chưa ai xử lý
#  3. Chạy worker cho task Resume rồi Ready (tối đa MAX_WORKERS, chia lượt giữa các dự án)
#  4. Dọn worktree (và nhánh task đã ghép vào epic) của task Done/Cancelled
#  5. Xóa log cũ;  6. mỗi 30 phút dọn epic đã merge (ahq cleanup --all);  7. mỗi 6 giờ gửi model Codex lên board
# Được gọi bởi launchd (tham số "schedule"), bởi kick khi task đổi trạng thái ("kick"),
# bởi nút trong app ("app"), hoặc chạy tay (không tham số).
HQ="$(cd "$(dirname "$0")" && pwd)"
source "$HQ/lib/common.sh"
[ -n "$AHQ_URL" ] || { log "Chưa có AHQ_URL"; exit 0; }
export AHQ_ACTOR=dispatcher
cd "$HQ" || exit 1   # kick chạy từ worktree của worker, có thể bị chính lượt này dọn mất

# Ghi lại lượt này: state/dispatch.json cho app, và báo board để dashboard đếm ngược tới lượt sau.
TRIGGER="${1:-manual}"
case "$TRIGGER" in schedule|kick|app|manual) ;; *) TRIGGER=manual ;; esac
# Lượt của launchd chạy trong ngữ cảnh macOS không cho đọc ~/Desktop, ~/Documents (TCC), nên git vào
# repo ở đó báo "Operation not permitted". Nếu tmux server đang chạy (mở từ app/Terminal, worker cũng
# chạy ở đó) thì chuyển lượt sang tmux để có cùng quyền. Không có tmux thì chạy tiếp ở đây; các bước
# dọn tự bỏ qua khi git lỗi. Cách triệt để: để repo ngoài Desktop/Documents/Downloads.
# Phiên tmux bị mất (macOS Force Quit app worker chạy kéo theo cả server, máy thiếu bộ nhớ...) mà không phải do stop.sh:
# mở lại ở đây, để planner và worker không nằm im tới khi bấm Start. Server do launchd chạy (ensure_tmux_server), nên
# tạo từ đâu cũng được; bình thường lib/tmux-server.sh đã tự mở lại phiên ngay khi launchd khởi động lại server.
if [ ! -f "$HQ/state/paused" ]; then
  # Server workers tạo trước khi có tác vụ launchd (không thuộc launchd): hết worker thì tắt, để launchd mở lại đúng cách.
  # Chỉ làm ở lượt chưa chạy trong tmux (tắt server từ bên trong thì chính lượt này chết theo).
  if [ -z "$AHQ_VIA_TMUX" ] && tmux_w list-sessions >/dev/null 2>&1 && ! tmux_job_running workers \
    && ! tmux_w list-windows -t workers -F '#W' 2>/dev/null | grep -q '^T-'; then
    tmux_w kill-server 2>/dev/null; sleep 1
    ensure_workers && log "Chuyển tmux workers sang tác vụ launchd riêng"
  fi
  # Đang chuyển từ tmux cũ (socket mặc định, planner và worker chung một server): planner cũ còn thì không mở thêm
  # planner thứ hai ở server mới (hai planner cùng resume một session)
  if ! tmux_p has-session -t planner 2>/dev/null && ! tmux -L default has-session -t planner 2>/dev/null; then
    sync_planner_windows --create >/dev/null && log "tmux planner bị mất: mở lại planner"
  fi
  if ! tmux_w has-session -t workers 2>/dev/null; then
    ensure_workers && log "tmux workers bị mất: mở lại phiên workers"
  fi
fi
if [ "$TRIGGER" = schedule ] && [ -z "$AHQ_VIA_TMUX" ] && tmux_w list-sessions >/dev/null 2>&1; then
  tmux_w run-shell -b "AHQ_VIA_TMUX=1 /bin/bash $(printf '%q' "$HQ/dispatcher.sh") schedule >> $(printf '%q' "$HQ/logs/launchd-dispatcher.log") 2>&1" \
    && exit 0
fi
INTERVAL="${DISPATCH_INTERVAL:-120}"
NOW=$(date +%s)
PAUSED=false; [ -f "$HQ/state/paused" ] && PAUSED=true
LAST_SCHEDULED=$(jq -r '.last_scheduled // 0' "$HQ/state/dispatch.json" 2>/dev/null || echo 0)
[ "$TRIGGER" = schedule ] && LAST_SCHEDULED=$NOW
jq -nc --arg t "$TRIGGER" --argjson at "$NOW" --argjson ls "${LAST_SCHEDULED:-0}" --argjson i "$INTERVAL" --argjson p "$PAUSED" \
  '{trigger: $t, at: $at, last_scheduled: $ls, interval: $i, paused: $p}' > "$HQ/state/dispatch.json.tmp" \
  && mv "$HQ/state/dispatch.json.tmp" "$HQ/state/dispatch.json"
( api POST dispatcher/runs "$(jq -nc --arg t "$TRIGGER" --argjson i "$INTERVAL" --argjson p "$PAUSED" \
    '{trigger: $t, interval: $i, paused: $p}')" >/dev/null 2>&1 & )
# Đang tạm dừng (stop.sh): không giao task, không mở lại phiên tmux. start.sh bỏ tạm dừng.
$PAUSED && exit 0

LOCK="$HQ/state/dispatch.lock"
AGAIN="$HQ/state/dispatch.again"
find "$HQ/state" -maxdepth 1 -name dispatch.lock -mmin +15 -exec rmdir {} \; 2>/dev/null
# Lượt khác đang chạy: để lại cờ, lượt đó sẽ chạy thêm một vòng khi xong
mkdir "$LOCK" 2>/dev/null || { touch "$AGAIN"; exit 0; }
# Khóa repo đang bận thì bỏ qua việc dọn, lượt sau làm: dispatcher đứng chờ thì không mở được worker mới
REPO_LOCK_MAX=10
ROUND=$(mktemp -d "$HQ/state/round.XXXXXX")
# Có lượt gọi tới đúng lúc lượt này đã qua vòng kiểm tra cuối: gọi lại ngay, không để task chờ tới lượt launchd sau
trap 'rmdir "$LOCK" 2>/dev/null; rm -rf "${ROUND:?}"; [ -f "$AGAIN" ] && kick 1' EXIT

for round in 1 2 3; do
rm -f "$AGAIN"; rm -f "${ROUND:?}"/*

WS="workers"
# Chưa có phiên workers mà lượt này đang ở trong tmux (vd kick từ planner): chờ lượt launchd sau mở phiên
ensure_workers || { log "Không mở được tmux workers (tác vụ launchd com.agenthq.tmux-workers): chờ lượt sau"; break; }

running() { worker_windows | grep -c '^T-' ; }
has_window() { worker_windows | grep -qx "$1"; }

# deps_done TASK_JSON -> 0 nếu mọi task trong blocked_by đã Done (board tính sẵn)
deps_done() { [ "$(printf '%s' "$1" | jq -r '.deps_done')" = "true" ]; }

# deps_merged TASK_JSON -> 0 nếu mọi epic khác (cùng repo) mà task phụ thuộc vào đã merge vào nhánh chính; 1 nếu còn phải
# chờ (ghi tên epic ở state/<task>.waitmerge cho ahq list); 2 nếu chưa biết (board hoặc git lỗi), lượt sau thử lại.
# Kết quả từng epic giữ trong $ROUND để nhiều task chờ chung một epic chỉ kiểm tra (fetch, gọi GitHub) một lần mỗi vòng.
deps_merged() (
  key="T-$(printf '%s' "$1" | jq -r '.id')"; wait="$HQ/state/$key.waitmerge"
  proj=$(printf '%s' "$1" | prop project)
  [ -n "$(printf '%s' "$1" | jq -r '.blocked_by[]?')" ] && project_names | grep -qxF "$proj" || exit 0
  epics=$(cross_epics "$1") || exit 2
  [ -z "$epics" ] || load_project "$proj"
  for e in $epics; do
    c="$ROUND/$PROJECT.$e"
    if [ ! -f "$c" ]; then
      if epic_merged "$e"; then echo 1 > "$c"; else
        [ -f "$ROUND/fetch.$PROJECT" ] || { fetch_base; touch "$ROUND/fetch.$PROJECT"; }
        if epic_merged "$e"; then echo 1 > "$c"; else echo 0 > "$c"; fi
      fi
    fi
    [ "$(cat "$c")" = 1 ] && continue
    [ "$(cat "$wait" 2>/dev/null)" = "epic/$e" ] || { echo "epic/$e" > "$wait"; log "$key chờ epic/$e merge vào $BASE_BRANCH"; }
    exit 1
  done
  rm -f "$wait"
)

# 1. Mở khóa task Waiting
query_status Waiting | jq -c '.[] | select(.deps_done)' | while IFS= read -r page; do
  deps_merged "$page" || continue
  id=$(printf '%s' "$page" | jq -r '.id')
  set_status "$id" Ready Waiting && log "$(task_key "$id") Waiting -> Ready"
done

# 1b. Task mồ côi: "In progress" mà không còn cửa sổ worker và tiến trình worker-run (state/<task>.pid) đã chết, vd tmux
# worker bị macOS Force Quit kèm app worker đang chạy (Blender). Lần đầu chạy lại (Resume, hoặc Ready nếu chưa có
# session); lần thứ hai thì Failed: chính task đó nhiều khả năng làm chết worker, chạy lại nữa chỉ lặp vòng.
# Đếm ở state/<task>.orphan, xóa khi dọn task. Đổi trạng thái có điều kiện (expect_status) để không đè task vừa xong.
query_status "In progress" | jq -r '.[] | "\(.id) \(.session_id // "")"' | while read -r id sid; do
  key=$(task_key "$id")
  has_window "$key" && continue
  pidf="$HQ/state/$key.pid"
  if [ -f "$pidf" ] && ps -p "$(cat "$pidf")" -o command= 2>/dev/null | grep -F worker-run | grep -qF -- "$id"; then continue; fi
  n=$(( $(cat "$HQ/state/$key.orphan" 2>/dev/null || echo 0) + 1 ))
  if [ "$n" -ge 2 ]; then
    update_task "$id" "$(kv question "Worker chết giữa chừng lần thứ $n (tmux worker bị tắt, thường do macOS Force Quit app mà worker chạy, vd Blender). Không tự chạy lại nữa: xem log rồi Resume tay khi đã xử lý.")" \
      "$(kv status Failed)" "$(kv expect_status "In progress")" >/dev/null 2>&1 || continue
    log "$key worker chết giữa chừng lần $n -> Failed"; notify "⛔ $key: worker chết giữa chừng lần $n, chuyển Failed (không tự chạy lại)"
  else
    to=Ready; [ -n "$sid" ] && to=Resume
    set_status "$id" "$to" "In progress" >/dev/null 2>&1 || continue
    log "$key worker chết giữa chừng -> $to"; notify "⚠️ $key: worker chết giữa chừng, tự chạy lại ($to)"
  fi
  echo "$n" > "$HQ/state/$key.orphan"; rm -f "$pidf"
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
  tmux_w new-window -d -t "$WS:" -n "$key" "$(printf '%q ' "$HQ/worker-run.sh" "$id" "$mode")"
  log "$key bắt đầu ($mode)"
}

# fair_order: xếp task chia lượt giữa các dự án (MAX_WORKERS là tổng cho mọi dự án).
# Thứ hạng = số worker dự án đó đang chạy + thứ tự của task trong dự án, nên mỗi dự án lần lượt
# được một chỗ và dự án đang chạy ít được ưu tiên, thay vì dự án nhiều task chiếm hết.
fair_order() {
  local busy
  busy=$(query_status "In progress" | jq -c 'group_by(.project) | map({key: .[0].project, value: length}) | from_entries' 2>/dev/null)
  [ -n "$busy" ] || busy='{}'
  jq -c --argjson busy "$busy" '
    group_by(.project)
    | map(sort_by(.id) | to_entries | map(.value + {_rank: (.key + ($busy[.value.project] // 0))}))
    | add // [] | sort_by(._rank, .id) | .[] | del(._rank)'
}

for st in Resume Ready; do
  slots=$(( ${MAX_WORKERS:-3} - $(running) ))
  [ "$slots" -le 0 ] && break
  query_status "$st" | fair_order | while IFS= read -r page; do
    [ "$(( ${MAX_WORKERS:-3} - $(running) ))" -le 0 ] && break
    id=$(printf '%s' "$page" | jq -r '.id')
    # Hết giới hạn sử dụng Claude (state/claude-limit): chưa mở worker Claude, task Codex vẫn chạy
    if claude_limited; then
      tmodel=$(printf '%s' "$page" | jq -r '.model // ""')
      case "$tmodel" in codex|codex/*) ;; *) [ "${WORKER_PROVIDER:-claude}" = codex ] || continue ;; esac
    fi
    if [ "$st" = "Ready" ] && ! deps_done "$page"; then
      set_status "$id" Waiting Ready && log "$(task_key "$id") còn phụ thuộc -> Waiting"
      continue
    fi
    if [ "$st" = "Ready" ]; then
      deps_merged "$page"; rc=$?
      [ "$rc" = 1 ] && set_status "$id" Waiting Ready && log "$(task_key "$id") phụ thuộc chưa merge -> Waiting"
      [ "$rc" = 0 ] || continue
    fi
    if [ "$st" = "Resume" ]; then launch "$id" resume Resume; else launch "$id" new Ready; fi
  done
done

# 4. Dọn worktree và nhánh của task Done/Cancelled. Xét cả state/T-*.id lẫn thư mục worktrees/T-*,
#    nên lần dọn nào bị lỗi thì lượt sau dọn lại.
keys=$( { ls "$HQ"/state/ 2>/dev/null | sed -n 's/^\(T-[0-9]*\)\.id$/\1/p'; ls "$HQ"/worktrees/ 2>/dev/null | grep -E '^T-[0-9]+$'; } | sort -u)
for key in $keys; do
  has_window "$key" && continue
  page=$(get_task "$key" 2>/dev/null) || continue
  s=$(printf '%s' "$page" | prop status)
  case "$s" in
    Done|Cancelled)
      p=$(printf '%s' "$page" | prop project)
      project_names | grep -qx "${p:-$(project_names | head -n1)}" || { rm -f "$HQ/state/$key.id"; continue; }
      load_project "$p"
      cleanup_task "$key" "$s" "$(printf '%s' "$page" | prop branch)" "$(printf '%s' "$page" | prop epic)" ;;
  esac
done
for p in $(project_names); do
  load_project "$p"; git -C "$REPO_DIR" worktree prune 2>/dev/null
done

[ -f "$AGAIN" ] || break
done

# 5. Log của task không đổi quá LOG_KEEP_DAYS ngày thì xóa. Log chung giữ 5000 dòng cuối.
find "$HQ/logs" -maxdepth 1 -name 'T-*' -mtime +"${LOG_KEEP_DAYS:-30}" -delete 2>/dev/null
# Ảnh worker chụp cho task "Cần nhìn hình": giữ 7 ngày cho planner và người dùng xem
[ ! -d "$HQ/state/shots" ] || find "$HQ/state/shots" -mindepth 1 -maxdepth 1 -name 'T-*' -mtime +7 -exec rm -rf {} + 2>/dev/null
if [ "$(wc -l < "$HQ/logs/agent-hq.log" 2>/dev/null || echo 0)" -gt 10000 ]; then
  tail -n 5000 "$HQ/logs/agent-hq.log" > "$HQ/logs/agent-hq.log.tmp" && mv "$HQ/logs/agent-hq.log.tmp" "$HQ/logs/agent-hq.log"
fi
# 6. Mỗi 30 phút: dọn epic đã merge hết vào nhánh chính (chạy nền, cần gọi GitHub)
if [ -z "$(find "$HQ/state" -maxdepth 1 -name cleanup.stamp -mmin -30 2>/dev/null)" ]; then
  touch "$HQ/state/cleanup.stamp"
  # Chỉ ghi lại epic được dọn hoặc lỗi, bỏ các dòng "bỏ qua" lặp lại mỗi lượt
  ( nohup /bin/bash -c '"$1" cleanup --all 2>&1 | grep -v ": bỏ qua" | sed "s/^/[$(date "+%F %T")] /" >> "$2"' \
      cleanup "$HQ/bin/ahq" "$HQ/logs/cleanup.log" >/dev/null 2>&1 & ) >/dev/null 2>&1
fi
# 6b. Mỗi lượt, khi AUTO_MERGE=1: dự phòng khi mất sự kiện (ahq pr đã tự merge ngay sau khi tạo PR). Thử tự merge
#     (hoặc tạo task sửa) epic dev xong có PR mở mà trạng thái vừa đổi: epic xong trước khi bật cờ, máy tắt giữa
#     chừng, PR bị conflict vì nhánh chính đổi. Epic không đổi thì bỏ qua ngay (chạy nền, có khóa một lượt một lúc)
if [ "${AUTO_MERGE:-0}" = 1 ]; then
  ( nohup "$HQ/bin/ahq" _auto-merge >/dev/null 2>>"$HQ/logs/agent-hq.log" & ) >/dev/null 2>&1
fi
# 7. Mỗi 6 giờ: gửi danh sách model trên máy (Codex, alias Claude) lên board để web hiển thị và cho chọn (chạy nền)
if [ -z "$(find "$HQ/state" -maxdepth 1 -name models.stamp -mmin -360 2>/dev/null)" ]; then
  touch "$HQ/state/models.stamp"
  ( nohup "$HQ/bin/ahq" models --refresh --sync >/dev/null 2>>"$HQ/logs/agent-hq.log" & ) >/dev/null 2>&1
fi
exit 0
