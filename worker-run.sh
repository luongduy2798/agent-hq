#!/bin/bash
# Chạy 1 worker cho 1 task (dispatcher gọi trong cửa sổ tmux).
# Dùng: worker-run.sh <TASK_ID> <new|resume>
HQ="$(cd "$(dirname "$0")" && pwd)"
source "$HQ/lib/common.sh"
export AHQ_ACTOR=dispatcher

ID=$(norm_id "$1"); MODE="${2:-new}"
KEY=$(task_key "$ID")
LOGJ="$HQ/logs/$KEY.jsonl"
LOGT="$HQ/logs/$KEY.log"
WT="$HQ/worktrees/$KEY"
echo "$ID" > "$HQ/state/$KEY.id"

say() { echo "[$(date '+%T')] $*" | tee -a "$LOGT"; }
fail_task() { say "THẤT BẠI: $*"; ahq fail "$ID" "$*" >/dev/null; notify "⛔ $KEY thất bại: $*"; sleep 5; exit 1; }

page=$(get_task "$ID") || fail_task "Không đọc được task trên board ($AHQ_URL)"
NAME=$(printf '%s' "$page" | prop name)
SPEC=$(printf '%s' "$page" | prop spec)
EPIC=$(printf '%s' "$page" | prop epic)
AREA=$(printf '%s' "$page" | prop area)
MODEL=$(printf '%s' "$page" | prop model)
EFFORT=$(printf '%s' "$page" | prop effort)
AUTONOMY=$(printf '%s' "$page" | prop autonomy)
SID=$(printf '%s' "$page" | prop session_id)
BRANCH=$(printf '%s' "$page" | prop branch)
ANSWER=$(printf '%s' "$page" | prop answer)

PROJ=$(printf '%s' "$page" | prop project)
if [ -n "$PROJ" ] && ! project_names | grep -qx "$PROJ"; then
  fail_task "Dự án '$PROJ' không có trong projects.conf"
fi
load_project "$PROJ"

# Task để trống model/effort: ghi giá trị mặc định thực dùng lên board để web và app hiển thị đúng
if [ -z "$MODEL" ] || [ -z "$EFFORT" ]; then
  update_task "$ID" "$(jq -nc --arg m "${MODEL:-$DEFAULT_MODEL}" --arg e "${EFFORT:-$DEFAULT_EFFORT}" '{model: $m, effort: $e}')" 2>/dev/null
fi
MODEL="${MODEL:-$DEFAULT_MODEL}"
EFFORT="${EFFORT:-$DEFAULT_EFFORT}"
AUTONOMY="${AUTONOMY:-Auto}"

if [ -z "$BRANCH" ]; then
  SLUG=$(printf '%s' "$NAME" | perl -CS -MUnicode::Normalize -pe '$_=NFD($_); s/\pM//g; s/\x{111}/d/g; s/\x{110}/D/g' 2>/dev/null \
    | tr 'A-Z' 'a-z' | tr -cs 'a-z0-9' '-' | sed 's/^-*//; s/-*$//' | cut -c1-40)
  BRANCH="task/$(printf '%s' "$KEY" | tr 'A-Z' 'a-z')${SLUG:+-$SLUG}"
fi

say "=== $KEY ($MODE) [$PROJECT] $NAME | model=$MODEL effort=$EFFORT | ${EPIC:-không epic, từ $BASE_BRANCH} ==="

# Chuẩn bị worktree. Có epic: tách từ nhánh epic trên máy (đã chứa các task Done), không fetch.
# Không có epic: tách từ origin/<nhánh chính>. Mọi thao tác ghi lên repo nằm trong khóa repo.
if [ -n "$EPIC" ]; then
  ensure_epic "$EPIC" 2>>"$LOGT" || fail_task "Không chuẩn bị được $EPIC (xem $LOGT)"
  FROM="$EPIC"
else
  FROM="origin/$BASE_BRANCH"
fi
if [ ! -d "$WT" ]; then
  repo_lock || fail_task "Không lấy được khóa repo"
  if [ -z "$EPIC" ]; then
    git -C "$REPO_DIR" fetch -q origin || { repo_unlock; fail_task "git fetch thất bại"; }
  fi
  git -C "$REPO_DIR" worktree prune 2>/dev/null
  if git -C "$REPO_DIR" show-ref --verify -q "refs/heads/$BRANCH"; then
    ERR=$(git -C "$REPO_DIR" worktree add -q "$WT" "$BRANCH" 2>&1)
  else
    ERR=$(git -C "$REPO_DIR" worktree add -q -b "$BRANCH" "$WT" "$FROM" 2>&1)
  fi || { repo_unlock; fail_task "Không tạo được worktree: $ERR"; }
  repo_unlock
  say "Worktree: $WT (nhánh $BRANCH, tách từ $FROM)"
fi
cd "$WT" || fail_task "Không vào được $WT"

INFO="Task $KEY: $NAME
Dự án: $PROJECT ($REPO_DIR)
Task ID: $KEY
Thư mục làm việc: $WT (git worktree, nhánh $BRANCH)
${EPIC:+Nhánh epic: $EPIC (trên máy). Khi bạn chạy ahq finish, nhánh task được tự ghép vào epic.
}Vùng code của task: ${AREA:-không chỉ định, giữ thay đổi gọn trong phạm vi task}
Mức tự chủ: $AUTONOMY
Lệnh test: ${TEST_CMD:-tự tìm trong repo}
Planner cần nhắn khi hỏi: planner-$PROJECT"

if [ "$MODE" = "resume" ] && [ -n "$SID" ]; then
  PROMPT="Phản hồi cho task của bạn:
$ANSWER

Tiếp tục làm task theo phản hồi trên và theo quy trình worker.
$INFO"
  SESSION_ARGS="--resume $SID"
else
  SID=$(uuidgen | tr 'A-Z' 'a-z')
  PROMPT="$INFO

Mô tả task:
$SPEC
${ANSWER:+
Ghi chú thêm: $ANSWER}"
  SESSION_ARGS="--session-id $SID"
fi

update_task "$ID" "$(kv session_id "$SID")" "$(kv branch "$BRANCH")" || say "Cảnh báo: không ghi được Session ID lên board"

export AHQ_TASK_ID="$KEY" AHQ_PROJECT="$PROJECT"
# shellcheck disable=SC2086
AHQ_ACTOR=worker claude -p "$PROMPT" $SESSION_ARGS \
  --name "$KEY" \
  --model "$MODEL" --effort "$EFFORT" \
  --permission-mode auto \
  --settings "$HQ/state/worker-settings.json" \
  --append-system-prompt-file "$HQ/skills/ahq-work/SKILL.md" \
  --max-turns "${WORKER_MAX_TURNS:-200}" \
  --output-format stream-json --verbose \
  2>>"$HQ/logs/$KEY.err" \
  | tee -a "$LOGJ" \
  | jq -R -r --unbuffered '
      fromjson? |
      if .type == "assistant" then
        (.message.content[]? |
          if .type == "text" then "💬 " + (.text | gsub("\n"; " ") | .[0:400])
          elif .type == "tool_use" then "🔧 " + .name + " " + ((.input.command // .input.file_path // .input.pattern // .input.description // "") | tostring | gsub("\n"; " ") | .[0:160])
          else empty end)
      elif .type == "result" then
        "🏁 KẾT THÚC: " + (.subtype // "?") + " | lượt=" + ((.num_turns // 0) | tostring) + " | chi phí≈$" + ((.total_cost_usd // 0) | tostring)
      else empty end' \
  | tee -a "$LOGT"

# Ghi số liệu
RESULT=$(tail -n 200 "$LOGJ" | jq -R -c 'fromjson? | select(.type == "result")' | tail -n1)
SUBTYPE=$(printf '%s' "$RESULT" | jq -r '.subtype // "unknown"' 2>/dev/null)
RUN_COST=$(printf '%s' "$RESULT" | jq -r '.total_cost_usd // 0' 2>/dev/null)
RUN_TURNS=$(printf '%s' "$RESULT" | jq -r '.num_turns // 0' 2>/dev/null)
RUN=$(jq -nc --arg c "${RUN_COST:-0}" --arg t "${RUN_TURNS:-0}" '{cost: ($c|tonumber? // 0), turns: ($t|tonumber? // 0)}')
api POST "tasks/$ID/run" "$RUN" >/dev/null || say "Cảnh báo: không ghi được số liệu"

# Worker phải tự chuyển trạng thái (finish -> Review / Needs approval / Failed). Nếu chưa thì đánh dấu lỗi.
STATUS=$(get_task "$ID" | prop status)
if [ "$STATUS" = "Review" ]; then
  # Dev xong: ghép vào epic trên máy ngay (conflict thì trả về worker rebase)
  merge_into_epic "$ID" 2>&1 | tee -a "$LOGT"
  STATUS=$(get_task "$ID" | prop status)
elif [ "$STATUS" = "In progress" ]; then
  if [ "$SUBTYPE" = "error_max_turns" ]; then
    ahq ask "$ID" "Worker hết số lượt ($WORKER_MAX_TURNS) trước khi xong. Cần chia nhỏ task hoặc cho chạy tiếp." >/dev/null
  else
    ahq ask "$ID" "Worker kết thúc ($SUBTYPE) mà không cập nhật trạng thái. Xem log: $LOGT" >/dev/null
  fi
  STATUS="Needs approval"
fi
say "Trạng thái cuối: $STATUS"
# Chạy dispatcher ngay: task phụ thuộc (hoặc vòng rebase) bắt đầu luôn
kick 5
# Tạo hoặc cập nhật PR vào nhánh chính (không merge). Người dùng merge lúc nào cũng được.
if [ "$STATUS" = "Done" ] && [ "${AUTO_PR:-1}" = 1 ]; then
  ahq pr "${EPIC:-$KEY}" --project "$PROJECT" 2>&1 | tee -a "$LOGT" \
    || notify "⚠️ [$PROJECT] Không tạo được PR cho ${EPIC:-$KEY}. Xem $LOGT"
fi
sleep 3
