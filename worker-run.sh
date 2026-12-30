#!/bin/bash
# Chạy 1 worker cho 1 task (dispatcher gọi trong cửa sổ tmux).
# Dùng: worker-run.sh <TASK_ID> <new|resume>
HQ="${AHQ_RUN_HQ:-$(cd "$(dirname "$0")" && pwd)}"
# Chạy từ một bản sao: bash đọc script dần trong lúc chạy, nên sửa (hoặc git pull) worker-run.sh khi worker
# đang chạy sẽ làm worker đó dừng giữa chừng (task kẹt ở Review vì bước ghép epic không chạy).
if [ -z "$AHQ_RUN_COPY" ]; then
  mkdir -p "$HQ/state/run"
  find "$HQ/state/run" -name 'worker-run.*.sh' -mtime +2 -delete 2>/dev/null
  copy="$HQ/state/run/worker-run.$$.sh"
  cp "$0" "$copy" && AHQ_RUN_COPY="$copy" AHQ_RUN_HQ="$HQ" exec /bin/bash "$copy" "$@"
fi
trap 'rm -f "$AHQ_RUN_COPY"' EXIT
export -n AHQ_RUN_COPY AHQ_RUN_HQ
source "$HQ/lib/common.sh"
export AHQ_ACTOR=dispatcher

ID=$(norm_id "$1"); MODE="${2:-new}"
KEY="${3:-$(task_key "$ID")}"
LOGJ="$HQ/logs/$KEY.jsonl"
LOGT="$HQ/logs/$KEY.log"
WT="$HQ/worktrees/$KEY"
echo "$ID" > "$HQ/state/$KEY.id"
# pid của worker-run: dispatcher dùng để nhận ra task mồ côi (In progress mà worker đã chết)
echo $$ > "$HQ/state/$KEY.pid"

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
# Công tắc WORKER_PROVIDER=codex (dự phòng khi sắp hết quota Claude): task haiku/sonnet/opus chạy bằng model Codex tương ứng,
# model Codex yếu hơn thì mức suy luận tăng một nấc (bảng ở codex_map). Task ghi rõ codex/<model> giữ nguyên.
# Board vẫn giữ model gốc; run_model ghi model thật.
if [ "${WORKER_PROVIDER:-claude}" = codex ]; then
  case "$MODEL" in haiku|sonnet|opus)
    CSLUG=$(codex_for "$MODEL"); CUP="$EFFORT"
    [ "$(codex_map "$MODEL" | cut -d' ' -f2)" = 1 ] && CUP=$(effort_up "$EFFORT")
    say "Công tắc Codex: $MODEL/$EFFORT -> codex${CSLUG:+/$CSLUG}, suy luận $CUP"
    MODEL="codex${CSLUG:+/$CSLUG}"; EFFORT="$CUP" ;;
  esac
fi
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
# Task phụ thuộc epic khác đã merge: epic này có thể được tạo từ trước đó. Kéo epic lên nhánh chính mới; epic đã có commit
# riêng thì ghép nhánh chính vào nhánh task, như task giải conflict (dòng "Đồng bộ nhánh chính" trong spec).
SYNC_FILE="$HQ/state/$KEY.syncbase"
if [ -n "$EPIC" ] && [ ! -d "$WT" ] && [ -n "$(cross_epics "$page")" ]; then
  sync_epic_base "$EPIC"
  case $? in 1) echo "origin/$BASE_BRANCH" > "$SYNC_FILE" ;; 2) fail_task "Không cập nhật được $EPIC theo $BASE_BRANCH" ;; esac
fi
sync_ref() { { printf '%s\n' "$SPEC" | sed -n 's/^Đồng bộ nhánh chính: *\(origin\/[^ ]*\).*/\1/p'; cat "$SYNC_FILE" 2>/dev/null; } | head -n1; }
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
  # Task giải conflict với nhánh chính (ahq epic-fix tạo): bắt đầu sẵn lượt merge để worker chỉ việc giải conflict
  SYNC_REF=$(sync_ref)
  if [ -n "$SYNC_REF" ]; then
    git -C "$REPO_DIR" fetch -q origin 2>>"$LOGT"
    if git -C "$WT" merge -q --no-ff --no-edit -m "Merge $SYNC_REF mới nhất vào $EPIC" "$SYNC_REF" >>"$LOGT" 2>&1; then
      say "Ghép $SYNC_REF vào $BRANCH không conflict (đã commit merge)"
    else
      say "Đang dở lượt merge $SYNC_REF: $(git -C "$WT" diff --name-only --diff-filter=U | wc -l | tr -d ' ') file conflict"
    fi
  fi
  repo_unlock
  say "Worktree: $WT (nhánh $BRANCH, tách từ $FROM)"
fi
SYNC_REF=$(sync_ref)
cd "$WT" || fail_task "Không vào được $WT"
# node_modules và thư mục hook git (husky) cho worktree task: file lock giống repo chính thì mượn node_modules của
# repo chính (symlink), khác thì hệ thống tự cài trong worktree. Nhờ vậy worker chạy được lint/test, và hook
# pre-commit chạy ngay khi worker commit (lỗi lint lộ ra ở đây thay vì lúc ghép vào epic).
NM_INFO=""
if prep_node_modules "$WT" >>"$LOGT" 2>&1; then
  if [ -L "$WT/node_modules" ]; then
    NM_INFO="node_modules trong worktree là liên kết CHỈ ĐỌC tới node_modules của repo chính: dùng để chạy lint, test, build. KHÔNG chạy npm/yarn/pnpm install, ci, add hay uninstall (sẽ ghi đè vào repo chính; hệ thống chặn). Thêm, gỡ, nâng gói thì chỉ sửa package.json và file lock: npm install --package-lock-only <gói> (gỡ: npm uninstall --package-lock-only <gói>; pnpm: --lockfile-only). Gói mới chưa có trong node_modules nên lint/test/build cần nó chưa chạy được: ghi rõ trong tóm tắt. Thư viện ngoài kế hoạch thì vẫn hỏi trước (ahq ask)."
  elif [ -d "$WT/node_modules" ]; then
    NM_INFO="node_modules đã được hệ thống cài sẵn trong worktree theo lockfile của nhánh. Không cần cài lại."
  fi
else
  NM_INFO="Hệ thống không cài được node_modules cho worktree (xem $LOGT). Không tự chạy npm install/ci (registry cần quyền máy không có); làm phần không cần node_modules và ghi rõ trong tóm tắt là chưa chạy được lint/test."
  say "Cảnh báo: không chuẩn bị được node_modules cho $WT"
fi

# Dự án thuộc nhóm (groups.conf): planner chung của nhóm, và code các repo cùng nhóm để đối chiếu (chỉ đọc).
# Mỗi repo: worktree epic cùng tên nếu có, không thì worktree planner (nhánh chính), không thì thư mục repo.
PLANNER=$(planner_of "$PROJECT")
SIBLINGS=(); SIB_INFO=""
if [ "$PLANNER" != "$PROJECT" ]; then
  for m in $(group_members "$PLANNER"); do
    [ "$m" = "$PROJECT" ] && continue
    mdir=$(
      load_project "$m"
      w=""; [ -n "$EPIC" ] && w=$(epic_wt "$EPIC")
      if [ -n "$w" ] && [ -d "$w" ]; then printf '%s' "$w"
      elif [ -d "$HQ/worktrees/planner-$m" ]; then printf '%s' "$HQ/worktrees/planner-$m"
      else printf '%s' "$REPO_DIR"; fi
    )
    [ -n "$mdir" ] && [ -d "$mdir" ] || continue
    SIBLINGS+=("$mdir")
    SIB_INFO="$SIB_INFO
- $m: $mdir"
  done
fi

# Chế độ kiểm tra (WORKER_CHECKS): nhanh khi đang phát triển, đầy đủ khi cần chặt
CHECKS=$(checks_mode)
if [ "$CHECKS" = fast ]; then
  CHECK_INFO="Kiểm tra: NHANH (đang phát triển, ưu tiên làm task cho nhanh). Không chạy test, lint, build hay typecheck; không viết test mới; không cài công cụ hay dựng database; không chụp màn hình. Đọc lại diff của mình, commit, rồi ahq finish (tóm tắt ghi \"chưa chạy test\"). Chế độ này đè lên mọi yêu cầu chạy test, lint, build, dựng database hay docker ghi trong mô tả task: bỏ qua hết. Ngoại lệ duy nhất: spec có dòng \"Bắt buộc kiểm tra: <lệnh>\" thì chạy đúng lệnh đó."
else
  CHECK_INFO="Kiểm tra: ĐẦY ĐỦ. Chạy test, lint, build liên quan, sửa tới khi pass. Lệnh test: ${TEST_CMD:-tự tìm trong repo}"
fi
# Spec có dòng "Cần nhìn hình: ...": worker tự chụp và chỉnh cho đúng (planner không dựng hình hộ), kể cả ở chế độ nhanh
TRIAL=""; is_trial "$page" && TRIAL=1
if [ -n "$TRIAL" ] || printf '%s\n' "$SPEC" | grep -qE '^[[:space:]*-]*Cần nhìn hình[*]*:'; then
  SHOTS="$HQ/state/shots/$KEY"; mkdir -p "$SHOTS"
  CHECK_INFO="$CHECK_INFO
Nhìn hình: spec có dòng \"Cần nhìn hình\" hoặc \"POC\" nên nếu kết quả là hình thì bạn PHẢI tự xem kết quả bằng mắt trước khi báo xong; dòng này đè lên lệnh cấm chụp màn hình và cấm build ở chế độ NHANH (chỉ phần cần để dựng trang xem). Cách làm: mục \"Nhìn hình\" trong quy trình worker. Thư mục lưu ảnh cuối: $SHOTS"
fi
if [ -n "$TRIAL" ]; then
  CHECK_INFO="$CHECK_INFO
POC: task này làm ra để người dùng xem hoặc để tìm hiểu, KHÔNG vào sản phẩm: hệ thống không ghép nhánh, không tạo PR. Kết quả là ảnh, hoặc báo cáo ngắn bao-cao.md, để trong $SHOTS. Code trong worktree chỉ cần đủ để ra kết quả. Cách làm: mục \"POC\" trong quy trình worker."
fi

INFO="Task $KEY: $NAME
Dự án: $PROJECT ($REPO_DIR)
Task ID: $KEY
Thư mục làm việc: $WT (git worktree, nhánh $BRANCH)
Repo chính $REPO_DIR là môi trường người dùng đang dùng: KHÔNG ghi gì vào đó, kể cả node_modules. Không tự symlink thư mục nào từ repo chính sang worktree, không chạy npm/yarn/pnpm install trong repo chính.
${NM_INFO:+$NM_INFO
}Repo có hook git (vd husky pre-commit chạy eslint): commit bị hook chặn thì sửa lỗi rồi commit lại, KHÔNG dùng --no-verify.
${EPIC:+Nhánh epic: $EPIC (trên máy). Khi bạn chạy ahq finish, nhánh task được tự ghép vào epic.
}${SYNC_REF:+Task ghép nhánh chính: worktree đã được bắt đầu merge $SYNC_REF (nếu còn file conflict, git status sẽ liệt kê). Giải conflict, git add, git commit --no-edit để hoàn tất merge. KHÔNG rebase, không squash, không git merge --abort: nhánh này phải giữ commit merge thì PR epic mới hết conflict.
}Vùng code của task: ${AREA:-không chỉ định, giữ thay đổi gọn trong phạm vi task}
Mức tự chủ: $AUTONOMY
$CHECK_INFO
Planner cần nhắn khi hỏi: planner-$PLANNER${SIB_INFO:+
Repo khác cùng nhóm $PLANNER (CHỈ ĐỌC để đối chiếu API, dữ liệu; không sửa, task của repo đó do worker khác làm):$SIB_INFO}"

# Model "codex" hoặc "codex/<model>": chạy Codex CLI thay cho Claude ("codex" dùng model trong config Codex). Ghi lại runner để lần chạy tiếp gọi đúng lệnh resume;
# task đổi giữa Claude và Codex thì chạy mới (phiên cũ của bên kia không dùng được).
RUNNER=claude; CODEX_MODEL=""; LIMIT_MSG=""
case "$MODEL" in codex) RUNNER=codex ;; codex/*) RUNNER=codex; CODEX_MODEL="${MODEL#codex/}" ;; esac
PREV_RUNNER=$(cat "$HQ/state/$KEY.runner" 2>/dev/null || echo claude)
echo "$RUNNER" > "$HQ/state/$KEY.runner"

if [ "$MODE" = "resume" ] && [ -n "$SID" ] && [ "$PREV_RUNNER" = "$RUNNER" ]; then
  PROMPT="Phản hồi cho task của bạn:
$ANSWER

Tiếp tục làm task theo phản hồi trên và theo quy trình worker.
$INFO"
  RESUME=1
else
  RESUME=""
  # Tóm tắt của các task phụ thuộc (ahq finish), để worker biết task trước đã làm gì mà không phải đọc lại hết code.
  # Lấy từ state/, hoặc từ thân commit ghép "<mã task>: ..." trên nhánh epic của task đó nếu state đã dọn.
  DEP_NOTES=""
  # Task phụ thuộc có thể thuộc repo khác cùng nhóm (vd app chờ server): đọc commit ở repo của chính task đó.
  DEP_NOTES=""
  for d in $(printf '%s' "$page" | prop blocked_by | tr ',' ' '); do
    dtask=$(get_task "$d"); dkey=$(printf '%s' "$dtask" | prop key)
    dproj=$(printf '%s' "$dtask" | prop project); depic=$(printf '%s' "$dtask" | prop epic)
    drepo="$REPO_DIR"; dwhere="cùng repo, code đã có trong worktree"
    if [ -n "$dproj" ] && [ "$dproj" != "$PROJECT" ] && project_names | grep -qxF "$dproj"; then
      drepo=$(load_project "$dproj"; printf '%s' "$REPO_DIR")
      dwt=$(load_project "$dproj"; [ -n "$depic" ] && epic_wt "$depic")
      [ -n "$dwt" ] && [ -d "$dwt" ] || dwt="$drepo"
      dwhere="repo $dproj, code ở $dwt, chỉ đọc"
    fi
    dsum=$(cat "$HQ/state/$dkey.summary" 2>/dev/null)
    if [ -z "$dsum" ]; then
      dref="--all"
      [ -n "$depic" ] && git -C "$drepo" show-ref --verify -q "refs/heads/epic/${depic#epic/}" && dref="refs/heads/epic/${depic#epic/}"
      # Chỉ khớp tiêu đề commit (không khớp dòng trong thân commit khác)
      dsha=$(git -C "$drepo" log "$dref" --format='%H %s' --grep="^$dkey: " 2>/dev/null \
        | awk -v k="$dkey: " 'substr($0, 42, length(k)) == k { print $1; exit }')
      [ -n "$dsha" ] && dsum=$(git -C "$drepo" log -1 --format=%b "$dsha" 2>/dev/null)
    fi
    # Cắt theo ký tự (jq), không theo byte: dispatcher chạy với locale C nên cut -c làm vỡ chữ có dấu
    dsum=$(printf '%s' "$dsum" | tr '\n' ' ' | jq -Rrs '.[0:600]')
    DEP_NOTES="$DEP_NOTES
- $dkey $(printf '%s' "$dtask" | prop name) ($dwhere): ${dsum:-không có tóm tắt}"
  done
  PROMPT="$INFO

Mô tả task:
$SPEC${ANSWER:+

Ghi chú thêm: $ANSWER}${DEP_NOTES:+

Task làm trước mà task này phụ thuộc (đọc thêm code khi cần):$DEP_NOTES}"
fi

export AHQ_TASK_ID="$KEY" AHQ_PROJECT="$PROJECT"
LOGJ_START=$(wc -l < "$LOGJ" 2>/dev/null || echo 0)

# Commit thay đổi của worker Codex trong worktree: kết thúc merge epic đang dở (nếu có), rồi commit phần còn lại
codex_commit() {
  COMMIT_ERR=""
  if git grep -n -I -E '^(<<<<<<<|>>>>>>>) ' -- . >/dev/null 2>&1; then
    COMMIT_ERR="còn dấu conflict trong: $(git grep -l -I -E '^(<<<<<<<|>>>>>>>) ' -- . | tr '\n' ' ')"
    return 1
  fi
  git add -A || { COMMIT_ERR="git add lỗi"; return 1; }
  if [ -f "$(git rev-parse --git-path MERGE_HEAD)" ]; then
    COMMIT_ERR=$(git commit -q --no-edit 2>&1) || return 1
    say "Đã commit merge epic cho Codex"
  fi
  if ! git diff --cached --quiet; then
    local summary
    summary=$(cat "$HQ/state/$KEY.summary" 2>/dev/null)
    COMMIT_ERR=$(git commit -q -m "$KEY: $NAME" ${summary:+-m "$summary"} 2>&1) || return 1
    say "Đã commit thay đổi của Codex ($(git rev-parse --short HEAD))"
  fi
  COMMIT_ERR=""
}

if [ "$RUNNER" = codex ]; then
  CODEX=$(codex_bin)
  RUN_MODEL="${CODEX_MODEL:-$(codex_default_model)}"
  # Mức suy luận: giữ nguyên nếu model hỗ trợ, không thì lấy mức cao nhất model hỗ trợ mà không vượt quá
  CEFF=$(effort_fit "$EFFORT" "$(codex_efforts "$RUN_MODEL")")
  say "Codex: $CODEX ($("$CODEX" --version 2>/dev/null)), model ${RUN_MODEL:-theo config Codex}${CODEX_MODEL:+ (chọn trên task)}, suy luận $CEFF"
  # Sandbox workspace-write: Codex chỉ ghi được trong worktree, state/ và logs/ của HQ; có mạng vì lệnh ahq
  # gọi board. Codex luôn khóa thư mục .git nên không tự commit được: script lo phần git (merge epic khi
  # conflict, commit khi xong). Danh sách chặn lệnh của worker Claude không áp cho Codex.
  CODEX_CFG=(-c 'approval_policy="never"' -c 'sandbox_mode="workspace-write"'
    -c "sandbox_workspace_write.writable_roots=[\"$HQ/state\",\"$HQ/logs\"]"
    -c 'sandbox_workspace_write.network_access=true'
    -c 'shell_environment_policy.inherit="all"'
    -c "model_reasoning_effort=\"$CEFF\"")
  [ -n "$CODEX_MODEL" ] && CODEX_CFG+=(-m "$CODEX_MODEL")
  CODEX_RULES="Bạn là worker Codex của agent-hq, chạy trong sandbox: không ghi được thư mục .git.
- KHÔNG chạy git add, commit, merge, rebase, stash, checkout hay push: sẽ lỗi. Hệ thống tự commit khi bạn xong.
- Làm xong (đã sửa file, kiểm tra theo dòng Kiểm tra) thì chạy: ahq finish \$AHQ_TASK_ID \"<tóm tắt>\". Bỏ qua bước commit trong quy trình.
- Cần hỏi thì chạy ahq ask rồi kết thúc; hệ thống tự báo planner (bạn không có SendMessage).
- Không tạo PR."
  # Ghép epic bị conflict: chỉ dẫn trong phản hồi bảo rebase, nhưng Codex không ghi được .git. Script merge
  # epic mới nhất vào nhánh task; còn conflict thì để Codex sửa các file đó, script commit merge sau.
  if [ -n "$EPIC" ] && [ -f "$HQ/state/$KEY.conflicts" ] && [ ! -f "$(git rev-parse --git-path MERGE_HEAD)" ] \
    && ! git merge-base --is-ancestor "$EPIC" HEAD 2>/dev/null; then
    if git merge -q --no-edit "$EPIC" >>"$LOGT" 2>&1; then
      say "Đã merge $EPIC mới nhất vào nhánh task (không conflict)"
      CODEX_RULES="$CODEX_RULES
- Hệ thống đã merge $EPIC mới nhất vào nhánh task, không conflict. Bỏ qua chỉ dẫn rebase: kiểm tra lại theo dòng Kiểm tra rồi ahq finish."
    else
      CONFLICTS=$(git diff --name-only --diff-filter=U | tr '\n' ' ')
      say "Merge $EPIC có conflict: $CONFLICTS"
      CODEX_RULES="$CODEX_RULES
- Hệ thống đang merge $EPIC mới nhất vào nhánh task và bị conflict ở: $CONFLICTS
  Bỏ qua chỉ dẫn rebase: sửa các file đó cho hết dấu <<<<<<< ======= >>>>>>>, giữ đúng ý cả hai bên, kiểm tra theo dòng Kiểm tra, rồi ahq finish."
    fi
  fi
  # Prompt đưa qua stdin ("-"): quy trình bắt đầu bằng "---" sẽ bị hiểu nhầm là cờ nếu để làm tham số
  if [ -n "$RESUME" ]; then
    CODEX_CMD=("$CODEX" exec resume --json "${CODEX_CFG[@]}" "$SID" -)
    CODEX_PROMPT="$CODEX_RULES

$PROMPT"
  else
    CODEX_CMD=("$CODEX" exec --json -C "$WT" "${CODEX_CFG[@]}" -)
    CODEX_PROMPT="$(cat "$HQ/skills/ahq-work/SKILL.md")

$CODEX_RULES

$PROMPT"
  fi
  printf '%s\n' "$CODEX_PROMPT" | AHQ_ACTOR=worker "${CODEX_CMD[@]}" 2>>"$HQ/logs/$KEY.err" \
    | tee -a "$LOGJ" \
    | jq -R -r --unbuffered '
        fromjson? |
        if .type == "item.completed" and .item.type == "agent_message" then "💬 " + (.item.text | gsub("\n"; " ") | .[0:400])
        elif .type == "item.started" and .item.type == "command_execution" then "🔧 " + (.item.command | gsub("\n"; " ") | .[0:160])
        elif .type == "turn.completed" then "🏁 KẾT THÚC: success"
        elif .type == "turn.failed" or .type == "error" then "🏁 KẾT THÚC: lỗi " + ((.error.message // .message // "") | tostring | .[0:300])
        else empty end' \
    | tee -a "$LOGT"
  NEW_EVENTS=$(tail -n +"$((LOGJ_START + 1))" "$LOGJ")
  if [ -z "$RESUME" ]; then
    SID=$(printf '%s\n' "$NEW_EVENTS" | jq -R -r 'fromjson? | select(.type == "thread.started") | .thread_id' | head -n1)
    [ -n "$SID" ] && { update_task "$ID" "$(kv session_id "$SID")" "$(kv branch "$BRANCH")" || say "Cảnh báo: không ghi được Session ID lên board"; }
  fi
  if printf '%s\n' "$NEW_EVENTS" | jq -R -e -s 'split("\n") | map(fromjson? // empty) | any(.type == "turn.completed")' >/dev/null; then
    SUBTYPE=success
  else
    SUBTYPE=error
  fi
  # Commit giúp Codex khi task đã sang Review (Codex đã ahq finish)
  if [ "$(get_task "$ID" | prop status)" = "Review" ]; then
    codex_commit || ahq ask "$ID" "Không commit được thay đổi của worker Codex: $COMMIT_ERR. Xem $WT" >/dev/null
  fi
  RUN_COST=0
  RUN_TURNS=$(printf '%s\n' "$NEW_EVENTS" | jq -R -s 'split("\n") | map(fromjson? // empty) | map(select(.type == "item.completed" and .item.type == "command_execution")) | length')
else
  if [ -n "$RESUME" ]; then
    SESSION_ARGS="--resume $SID"
  else
    SID=$(new_uuid)
    SESSION_ARGS="--session-id $SID"
  fi
  update_task "$ID" "$(kv session_id "$SID")" "$(kv branch "$BRANCH")" || say "Cảnh báo: không ghi được Session ID lên board"
  CEFF=$(effort_fit "$EFFORT" "low medium high xhigh max")
  # Repo cùng nhóm: cho đọc (--add-dir), chặn sửa file ở đó. Luật Edit(...) áp cho mọi công cụ sửa file (cả Write);
  # đường dẫn tuyệt đối trong luật quyền viết "//...".
  SIB_ARGS=()
  if [ "${#SIBLINGS[@]}" -gt 0 ]; then
    SIB_ARGS=(--add-dir "${SIBLINGS[@]}" --disallowedTools)
    for s in "${SIBLINGS[@]}"; do SIB_ARGS+=("Edit(/$s/**)"); done
  fi
  claude_start_gap "$MODEL"
  # Quyền của worker lấy từ template mỗi lần chạy, để luật mới có hiệu lực mà không cần chạy lại setup.sh
  sed "s#__HQ__#$HQ#g" "$HQ/templates/worker-settings.json" > "$HQ/state/worker-settings.json.$$" \
    && mv "$HQ/state/worker-settings.json.$$" "$HQ/state/worker-settings.json"
  # shellcheck disable=SC2086
  AHQ_ACTOR=worker claude -p "$PROMPT" $SESSION_ARGS \
    ${SIB_ARGS[@]+"${SIB_ARGS[@]}"} \
    --name "$KEY" \
    --model "$MODEL" --effort "$CEFF" \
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
  RESULT=$(tail -n +"$((LOGJ_START + 1))" "$LOGJ" | jq -R -c 'fromjson? | select(.type == "result")' | tail -n1)
  SUBTYPE=$(printf '%s' "$RESULT" | jq -r '.subtype // "unknown"' 2>/dev/null)
  RUN_COST=$(printf '%s' "$RESULT" | jq -r '.total_cost_usd // 0' 2>/dev/null)
  # total_cost_usd là chi phí cộng dồn của cả phiên: chạy tiếp (resume) thì chỉ ghi phần tăng thêm so với lần trước cùng phiên
  RUN_SID=$(printf '%s' "$RESULT" | jq -r '.session_id // empty' 2>/dev/null)
  if [ -n "$RUN_SID" ] && [ "$LOGJ_START" -gt 0 ]; then
    PREV_COST=$(head -n "$LOGJ_START" "$LOGJ" | jq -R -r --arg s "$RUN_SID" 'fromjson? | select(.type == "result" and .session_id == $s) | .total_cost_usd // 0' | tail -n1)
    [ -n "$PREV_COST" ] && RUN_COST=$(jq -n --argjson c "${RUN_COST:-0}" --argjson p "$PREV_COST" '[$c - $p, 0] | max')
  fi
  # Hết giới hạn sử dụng (429 "You've hit your ... limit · resets ..."): tạm dừng worker Claude tới lúc reset
  LIMIT_MSG=$(printf '%s' "$RESULT" | jq -r 'select(.api_error_status == 429 or ((.result // "") | test("hit your .*limit"; "i"))) | .result // "limit"' 2>/dev/null)
  # Mất đăng nhập Claude (hết hạn, bị thu hồi): giữ task, nhắn thẳng người dùng
  AUTH_LOST=$(printf '%s' "$RESULT" | jq -r 'select(.is_error == true and (.api_error_status == 401 or ((.result // "")
    | test("run /login|failed to authenticate|login expired|login reached its time limit"; "i")))) | .result // "401"' 2>/dev/null)
  # Chạy được bình thường thì chắc chắn đang có đăng nhập
  [ "$(printf '%s' "$RESULT" | jq -r '.is_error' 2>/dev/null)" != false ] || claude_logout_clear
  RUN_TURNS=$(printf '%s' "$RESULT" | jq -r '.num_turns // 0' 2>/dev/null)
  # Model thật mà alias (sonnet, opus...) trỏ tới, lấy từ sự kiện init; đổi thì gửi bảng alias mới lên board
  RUN_MODEL=$(tail -n +"$((LOGJ_START + 1))" "$LOGJ" | jq -R -r 'fromjson? | select(.type == "system" and .subtype == "init") | .model // empty' | tail -n1)
  say "Model thật: ${RUN_MODEL:-không rõ}, suy luận $CEFF"
  # Quota Claude (5 giờ, 7 ngày) cho app: lưu riêng vì log thô bị xóa khi dọn epic
  USAGE_WIN=$(tail -n +"$((LOGJ_START + 1))" "$LOGJ" | jq -R -c 'fromjson? | select(.type == "rate_limit_event") | .rate_limit_info.unifiedWindows // empty' | tail -n1)
  if [ -n "$USAGE_WIN" ]; then
    jq -nc --argjson w "$USAGE_WIN" --arg at "$(date +%s)" '{at: ($at|tonumber), windows: $w}' > "$HQ/state/claude-usage.json.$$" \
      && mv "$HQ/state/claude-usage.json.$$" "$HQ/state/claude-usage.json"
  fi
  if remember_claude_model "$MODEL" "$RUN_MODEL"; then
    ( nohup "$HQ/bin/ahq" models --sync >/dev/null 2>>"$HQ/logs/agent-hq.log" & ) >/dev/null 2>&1
  fi
fi
RUN=$(jq -nc --arg c "${RUN_COST:-0}" --arg t "${RUN_TURNS:-0}" --arg m "${RUN_MODEL:-}" \
  '{cost: ($c|tonumber? // 0), turns: ($t|tonumber? // 0), model: $m}')
api POST "tasks/$ID/run" "$RUN" >/dev/null || say "Cảnh báo: không ghi được số liệu"

# Worker phải tự chuyển trạng thái (finish -> Review / Needs approval / Failed). Nếu chưa thì đánh dấu lỗi.
STATUS=$(get_task "$ID" | prop status)
if [ "$STATUS" = "Review" ]; then
  # Dev xong: ghép vào epic trên máy ngay (conflict thì trả về worker rebase)
  merge_into_epic "$ID" 2>&1 | tee -a "$LOGT"
  MERGE_RC=${PIPESTATUS[0]}
  STATUS=$(get_task "$ID" | prop status)
  # Lỗi không tự xử lý được (không tạo được worktree epic, mất nhánh...): task kẹt ở Review, phải báo người dùng
  [ "$MERGE_RC" = 1 ] && [ "$STATUS" = Review ] && \
    notify "⚠️ [$PROJECT] $KEY dev xong nhưng không ghép được vào ${EPIC:-epic}. Xem log: $LOGT. Sửa xong thì chạy: ahq merge $KEY"
elif [ "$STATUS" = "In progress" ] && [ -n "$AUTH_LOST" ]; then
  # Không hỏi planner (planner cũng mất đăng nhập): task về Resume, chạy tiếp cùng phiên khi đã đăng nhập lại
  claude_logout_mark
  update_task "$ID" "$(kv answer "Lần chạy trước dừng vì Claude trên máy hết đăng nhập, không phải lỗi của task. Làm tiếp từ chỗ đang dở.")" "$(kv status Resume)" >/dev/null
  STATUS="Resume"
  say "Mất đăng nhập Claude ($AUTH_LOST): task về Resume, chờ đăng nhập lại"
elif [ "$STATUS" = "In progress" ] && [ -n "$LIMIT_MSG" ]; then
  # Không hỏi planner: task về Resume, dispatcher chờ tới lúc reset rồi chạy tiếp (cùng phiên, đủ ngữ cảnh)
  UNTIL=$(limit_reset_epoch "$LIMIT_MSG")
  [ -f "$HQ/state/claude-limit" ] && [ "$(head -n1 "$HQ/state/claude-limit")" -ge "$UNTIL" ] 2>/dev/null || {
    printf '%s\n%s\n' "$UNTIL" "$LIMIT_MSG" > "$HQ/state/claude-limit"
    notify "⏸️ Worker Claude hết giới hạn sử dụng ($LIMIT_MSG). Tạm dừng worker Claude tới $(date_of "$UNTIL" '+%H:%M %d/%m'), task đang dở sẽ tự chạy tiếp."
  }
  update_task "$ID" "$(kv answer "Lần chạy trước dừng vì hết giới hạn sử dụng. Làm tiếp task từ chỗ đang dở.")" "$(kv status Resume)" >/dev/null
  STATUS="Resume"
  say "Hết giới hạn sử dụng: task về Resume, worker Claude tạm dừng tới $(date_of "$UNTIL" '+%H:%M %d/%m')"
elif [ "$STATUS" = "In progress" ]; then
  if [ "$SUBTYPE" = "error_max_turns" ]; then
    # Đủ số bước mỗi lần chạy (WORKER_MAX_TURNS, để worker chạy vòng vòng không đốt token mãi): tự chạy tiếp cùng phiên
    # WORKER_AUTO_CONTINUE lần, không nằm chờ ai. Vẫn chưa xong thì mới hỏi planner.
    N=$(( $(cat "$HQ/state/$KEY.maxturns" 2>/dev/null || echo 0) + 1 )); echo "$N" > "$HQ/state/$KEY.maxturns"
    if [ "$N" -le "${WORKER_AUTO_CONTINUE:-1}" ]; then
      update_task "$ID" "$(kv answer "Lần chạy trước dừng vì đủ ${WORKER_MAX_TURNS:-200} bước, không phải lỗi. Làm tiếp từ chỗ đang dở và gói lại: hoàn thành phần chính của spec, kiểm tra gọn một lượt, commit rồi ahq finish. Không đo, thử hay soát thêm ngoài phần đó; phần chưa kịp thì ghi vào tóm tắt. Đang kẹt lặp ở một chỗ thì ahq ask, nói rõ kẹt gì.")" "$(kv status Resume)" >/dev/null \
        && { STATUS="Resume"; say "Đủ ${WORKER_MAX_TURNS:-200} bước: tự chạy tiếp (lần $N)"; }
    fi
    [ "$STATUS" = Resume ] || ahq ask "$ID" "Worker đã chạy $N lần, mỗi lần đủ ${WORKER_MAX_TURNS:-200} bước, mà chưa xong. Xem log $LOGT: gần xong thì cho chạy tiếp, còn nhiều thì chốt phần đã làm và chia phần còn lại thành task khác." >/dev/null
  else
    ahq ask "$ID" "Worker kết thúc ($SUBTYPE) mà không cập nhật trạng thái. Xem log: $LOGT" >/dev/null
  fi
  [ "$STATUS" = Resume ] || STATUS="Needs approval"
fi
say "Trạng thái cuối: $STATUS"
# Chạy dispatcher ngay: task phụ thuộc (hoặc vòng rebase) bắt đầu luôn, và planner được báo kết quả của lần chạy này
kick 5
# Tạo hoặc cập nhật PR vào nhánh chính (không merge). Người dùng merge lúc nào cũng được.
make_pr() {
  ahq pr "${EPIC:-$KEY}" --project "$PROJECT" 2>&1 | tee -a "$LOGT"
  # Mã lỗi của ahq pr, không phải của tee (vd hook husky chặn push vì test, build lỗi)
  if [ "${PIPESTATUS[0]}" != 0 ]; then
    if [ -n "$EPIC" ] && [ "${AUTO_MERGE:-0}" = 1 ]; then
      # Tự merge bật: hook chặn push (test, build lỗi) thì epic-merge tạo task sửa trong epic (tối đa 3 vòng)
      ahq epic-merge "${EPIC#epic/}" --project "$PROJECT" --auto 2>&1 | tee -a "$LOGT"
    else
      notify "⚠️ [$PROJECT] Không tạo hoặc cập nhật được PR cho ${EPIC:-$KEY}. Tab Epic > Kiểm tra để xem nguyên nhân, Sửa để tạo task sửa trong epic. Log: $LOGT"
    fi
  fi
}
if [ "$STATUS" = "Done" ] && is_trial "$(get_task "$ID")"; then
  notify "👀 [$PROJECT] $KEY xong bản POC: $NAME. Kết quả ở $HQ/state/shots/$KEY (không ghép, không tạo PR)."
elif [ "$STATUS" = "Done" ] && [ "${AUTO_PR:-1}" = 1 ]; then
  # PR của epic đẩy ở nền (xếp hàng, chạy test, build vài phút): cửa sổ worker đóng ngay để nhường chỗ cho task khác.
  # Lượt nền chết giữa chừng thì ahq _auto-merge chạy lại. Task không có epic push từ chính worktree của nó nên chạy tại chỗ.
  # Chỉ đẩy khi cả epic đã hết task mở (cờ .done do epic_check_done đặt lúc ghép): đẩy theo từng task thì mỗi task lại chạy
  # test, build một lần mà chưa merge được gì. Đọc lại epic: planner có thể đã chuyển task sang epic khác lúc đang chạy.
  if [ -n "$EPIC" ]; then
    e=$(get_task "$ID" | prop epic); EPIC="${e:-$EPIC}"
    if [ -f "$HQ/state/epic-$PROJECT-${EPIC#epic/}.done" ]; then
      ( trap '' HUP; cd "$HQ"; make_pr </dev/null >/dev/null 2>&1 & )
    else say "$EPIC còn task chưa xong: chưa đẩy PR"; fi
  else make_pr; fi
fi
sleep 3
