#!/bin/bash
# Hàm dùng chung. Tương thích bash 3.2 (macOS).

HQ="${HQ:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
export HQ

[ -f "$HQ/state/env.sh" ] && source "$HQ/state/env.sh"
if [ -f "$HQ/config.env" ]; then
  source "$HQ/config.env"
else
  echo "Thiếu $HQ/config.env (copy từ config.example.env)" >&2
  exit 1
fi
source "$HQ/lib/os.sh"
export PATH="$HQ/bin:$PATH"
# PATH gốc (trước khi thêm Node của dự án), giữ qua các tiến trình con để load_project đổi dự án không cộng dồn
export AHQ_BASE_PATH="${AHQ_BASE_PATH:-$PATH}"

mkdir -p "$HQ/logs" "$HQ/state" "$HQ/worktrees"

# ---------- Dự án (projects.conf: tên|repo|nhánh chính|lệnh test) ----------
projects_list() {
  [ -f "$HQ/projects.conf" ] || return 0
  grep -vE '^[[:space:]]*(#|$)' "$HQ/projects.conf"
}
project_names() { projects_list | cut -d'|' -f1; }
# load_project [TÊN] -> đặt PROJECT, REPO_DIR, BASE_BRANCH, TEST_CMD (rỗng = dự án đầu tiên)
load_project() {
  local line
  line=$(projects_list | awk -F'|' -v n="$1" 'n=="" {print; exit} $1==n {print; exit}')
  [ -n "$line" ] || die "Không tìm thấy dự án '${1:-mặc định}' trong projects.conf"
  PROJECT=$(printf '%s' "$line" | cut -d'|' -f1)
  REPO_DIR=$(printf '%s' "$line" | cut -d'|' -f2)
  REPO_DIR="${REPO_DIR/#\~/$HOME}"
  BASE_BRANCH=$(printf '%s' "$line" | cut -d'|' -f3)
  BASE_BRANCH="${BASE_BRANCH:-main}"
  TEST_CMD=$(printf '%s' "$line" | cut -d'|' -f4-)
  # Node đúng bản repo yêu cầu (.nvmrc / .node-version, lấy từ nvm) cho mọi lệnh chạy trong repo: test của worker,
  # hook git (husky pre-push khi ahq pr). Không có thì dùng Node mặc định trong PATH (thường là Homebrew).
  local nb; nb=$(repo_node_bin "$REPO_DIR")
  export PATH="${nb:+$nb:}$AHQ_BASE_PATH"
}
# repo_node_bin THƯ_MỤC: thư mục bin của bản Node trong nvm khớp .nvmrc hoặc .node-version (bản mới nhất cùng tiền tố,
# vd "22" -> v22.12.0). Trống nếu repo không ghi, ghi kiểu alias (lts/*), hoặc máy chưa cài bản đó.
repo_node_bin() {
  local dir="$1" want v best="" root="${NVM_DIR:-$HOME/.nvm}/versions/node"
  want=$(cat "$dir/.nvmrc" "$dir/.node-version" 2>/dev/null | head -n1 | tr -d ' \r\t' | sed 's/^v//')
  [[ "$want" =~ ^[0-9]+(\.[0-9]+){0,2}$ ]] || return 0
  for v in $(ls "$root" 2>/dev/null | sed 's/^v//' | sort -t. -k1,1n -k2,2n -k3,3n); do
    case "$v" in "$want"|"$want".*) best="$v" ;; esac
  done
  [ -n "$best" ] && [ -x "$root/v$best/bin/node" ] && printf '%s' "$root/v$best/bin"
}

# ---------- Nhóm dự án (groups.conf: tên nhóm|dự án,dự án): một planner chung cho nhiều repo ----------
# Mỗi dự án trong nhóm vẫn là dự án riêng (repo, epic, PR, task riêng); chỉ planner là chung.
# groups_list: các dòng hợp lệ "nhóm|a,b". Bỏ qua dòng sai: tên nhóm không hợp lệ hoặc trùng tên dự án/nhóm khác,
# dưới 2 dự án, dự án không có trong projects.conf, dự án đã thuộc nhóm đứng trước.
groups_list() {
  [ -f "$HQ/groups.conf" ] || return 0
  grep -vE '^[[:space:]]*(#|$)' "$HQ/groups.conf" | tr -d ' \t\r' \
    | awk -F'|' -v names="$(project_names | paste -sd'|' -)" '
      BEGIN { n = split(names, a, "|"); for (i = 1; i <= n; i++) proj[a[i]] = 1 }
      {
        g = $1
        if (g !~ /^[A-Za-z0-9_.-]+$/ || length(g) > 40 || (g in proj) || (g in seen)) next
        m = split($2, mem, ","); ok = (m >= 2)
        for (i = 1; i <= m && ok; i++) {
          p = mem[i]
          if (!(p in proj) || (p in used) || ((NR, p) in here)) ok = 0
          here[NR, p] = 1
        }
        if (!ok) next
        for (i = 1; i <= m; i++) used[mem[i]] = 1
        seen[g] = 1; print g "|" $2
      }'
}
group_names() { groups_list | cut -d'|' -f1; }
is_group() { [ -n "$1" ] && group_names | grep -qxF "$1"; }
# group_members NHÓM: mỗi dòng một dự án
group_members() { groups_list | awk -F'|' -v g="$1" '$1 == g { n = split($2, m, ","); for (i = 1; i <= n; i++) print m[i]; exit }'; }
# group_of DỰ_ÁN: tên nhóm chứa dự án (trống nếu không thuộc nhóm nào)
group_of() { groups_list | awk -F'|' -v p="$1" '{ n = split($2, m, ","); for (i = 1; i <= n; i++) if (m[i] == p) { print $1; exit } }'; }
# planner_of DỰ_ÁN: tên planner phụ trách dự án (tên nhóm, hoặc chính dự án). Cửa sổ tmux planner:<tên>, session planner-<tên>.
planner_of() { local g; g=$(group_of "$1"); printf '%s' "${g:-$1}"; }
# planner_names: các planner cần chạy (nhóm và dự án lẻ), theo thứ tự projects.conf
planner_names() {
  local p
  for p in $(project_names); do planner_of "$p"; echo; done | awk 'NF && !seen[$0]++'
}
# Planner và worker chạy ở hai tmux server riêng (socket ahq-planner, ahq-workers), mỗi server là một tác vụ launchd riêng
# (com.agenthq.tmux-planner, com.agenthq.tmux-workers, chạy lib/tmux-server.sh). Worker chạy app có giao diện (Blender...)
# có thể bị macOS Force Quit kèm mọi tiến trình cùng nguồn khởi động: hai server cùng được tạo từ một chỗ (start.sh, một
# lượt dispatcher) thì chết chung, kể cả khi khác socket. Tác vụ launchd riêng thì chỉ server worker chết, launchd tự mở
# lại nó. Vì vậy không bao giờ để lệnh tmux tự tạo server (new-session khi server chưa chạy): gọi ensure_tmux_server trước.
AHQ_TMUX_P="ahq${AHQ_NS:+-$AHQ_NS}-planner"
AHQ_TMUX_W="ahq${AHQ_NS:+-$AHQ_NS}-workers"
tmux_sock() { if [ "$1" = planner ]; then echo "$AHQ_TMUX_P"; else echo "$AHQ_TMUX_W"; fi; }
tmux_p() { tmux -L "$AHQ_TMUX_P" "$@"; }
tmux_w() { tmux -L "$AHQ_TMUX_W" "$@"; }
# tmux_job_running planner|workers: server đó đang chạy dưới tác vụ launchd của nó
tmux_job_running() { svc_running "tmux-$1"; }
# ensure_tmux_server planner|workers: server đang chạy dưới tác vụ nền của nó, chưa có thì tạo. Trả lỗi nếu sau vài giây
# server vẫn chưa nhận lệnh.
ensure_tmux_server() {
  local name="$1" sock i tm
  sock=$(tmux_sock "$name")
  tmux -L "$sock" list-sessions >/dev/null 2>&1 && return 0
  tm=$(command -v tmux) || return 1
  svc_install "tmux-$name" --keep -- /bin/bash "$HQ/lib/tmux-server.sh" "$name" "$tm" || return 1
  svc_running "tmux-$name" || svc_start "tmux-$name"
  for i in $(seq 1 30); do tmux -L "$sock" list-sessions >/dev/null 2>&1 && return 0; sleep 0.2; done
  return 1
}
# worker_windows: tên các cửa sổ của phiên workers, gồm cả tmux cũ (socket mặc định) còn chạy worker từ trước khi tách.
# Phải ghi rõ -L default: trong tmux (lượt launchd chạy qua run-shell, kick từ cửa sổ worker) thì "tmux" trống là chính
# server workers, mỗi worker bị đếm hai lần và dispatcher tưởng hết chỗ khi mới có 3 worker.
worker_windows() { { tmux_w list-windows -t workers -F '#W'; tmux -L default list-windows -t workers -F '#W'; } 2>/dev/null; }
# ensure_workers: có phiên tmux "workers" (kèm cửa sổ giữ Mac thức), trong server workers do launchd chạy.
ensure_workers() {
  if ! tmux_w has-session -t workers 2>/dev/null; then
    ensure_tmux_server workers || return 1
    # Có thể tranh với lib/tmux-server.sh cùng tạo phiên: báo trùng phiên thì vẫn là có phiên
    tmux_w new-session -d -s workers -n home "echo 'Phiên worker: Ctrl+B rồi số để xem từng worker.'; while true; do sleep 3600; done" 2>/dev/null \
      || tmux_w has-session -t workers 2>/dev/null || return 1
  fi
  tmux_w list-windows -t workers -F '#W' | grep -qx awake || tmux_w new-window -d -t workers: -n awake "$AHQ_KEEP_AWAKE"
  return 0
}
# sync_planner_windows: phiên tmux "planner" có đúng mỗi planner một cửa sổ. Mở cửa sổ còn thiếu, đóng cửa sổ không còn
# dùng (vd dự án vừa được đưa vào nhóm). Session Claude (state/planner-<tên>.sid) giữ nguyên để mở lại vẫn resume được.
# Chưa có phiên "planner" (hệ thống đang dừng) thì không làm gì, trừ khi gọi kèm --create (start.sh, dispatcher).
sync_planner_windows() {
  local want have n
  want=$(planner_names)
  [ -n "$want" ] || return 0
  [ "$1" = --create ] || tmux_p has-session -t planner 2>/dev/null || return 0
  # Server planner luôn do launchd chạy (không để new-session tự tạo server, nó sẽ chết chung với nơi gọi)
  tmux_p has-session -t planner 2>/dev/null || ensure_tmux_server planner || return 1
  for n in $want; do
    if ! tmux_p has-session -t planner 2>/dev/null; then
      tmux_p new-session -d -s planner -n "$n" "$(printf '%q ' "$HQ/planner-loop.sh" "$n")" && echo "Mở planner $n"
    elif ! tmux_p list-windows -t planner -F '#W' | grep -qxF "$n"; then
      tmux_p new-window -d -t planner: -n "$n" "$(printf '%q ' "$HQ/planner-loop.sh" "$n")" && echo "Mở planner $n"
    fi
  done
  have=$(tmux_p list-windows -t planner -F '#W' 2>/dev/null)
  for n in $have; do
    printf '%s\n' "$want" | grep -qxF "$n" && continue
    # Chỉ đóng cửa sổ planner của agent-hq (dự án vừa vào nhóm, nhóm đã xóa), không đụng cửa sổ người dùng tự mở
    project_names | grep -qxF "$n" || [ -f "$HQ/state/planner-$n.sid" ] || continue
    tmux_p kill-window -t "planner:$n" 2>/dev/null && echo "Đóng planner $n (không còn dùng)"
  done
  return 0
}

log() { echo "[$(date '+%F %T')] $*" >> "$HQ/logs/agent-hq.log"; [ -n "$VERBOSE" ] && echo "$*" >&2; return 0; }
die() { echo "Lỗi: $*" >&2; exit 1; }

# ---------- Board API (agent-hq-board) ----------
# api METHOD PATH [JSON_BODY]   (PATH là phần sau /api/, ví dụ "tasks/12")
# Trả 0 nếu thành công, 3 nếu HTTP 409 (trạng thái đã đổi), 1 nếu lỗi khác.
api() {
  local method="$1" path="$2" body="$3" out code
  if [ -n "$AHQ_DRY_RUN" ]; then
    echo "DRY $method $path ${body:-}" >&2
    echo '{"id":0,"key":"T-0"}'
    return 0
  fi
  [ -n "$AHQ_URL" ] || die "Chưa điền AHQ_URL trong config.env"
  [ -n "$AHQ_TOKEN" ] || die "Chưa điền AHQ_TOKEN trong config.env"
  # Token đi qua stdin (curl -K -) để không lộ trong danh sách tiến trình.
  if [ -n "$body" ]; then
    out=$(printf 'header = "Authorization: Bearer %s"\n' "$AHQ_TOKEN" | curl -sS -K - -w '\n%{http_code}' --max-time 120 \
      -X "$method" "${AHQ_URL%/}/api/$path" -H "X-AHQ-Actor: ${AHQ_ACTOR:-cli}" \
      -H "Content-Type: application/json" --data-binary "$body")
  else
    out=$(printf 'header = "Authorization: Bearer %s"\n' "$AHQ_TOKEN" | curl -sS -K - -w '\n%{http_code}' --max-time 120 \
      -X "$method" "${AHQ_URL%/}/api/$path" -H "X-AHQ-Actor: ${AHQ_ACTOR:-cli}")
  fi || { echo "Không kết nối được $AHQ_URL" >&2; return 1; }
  code=$(printf '%s' "$out" | tail -n1)
  out=$(printf '%s' "$out" | sed '$d')
  if [ "$code" -ge 300 ] 2>/dev/null; then
    echo "Board API $method $path -> HTTP $code: $(printf '%s' "$out" | jq -r '.error? // .' 2>/dev/null)" >&2
    [ "$code" = 409 ] && return 3
    return 1
  fi
  printf '%s' "$out"
}

uri() { jq -rn --arg s "$1" '$s|@uri'; }

# Mã task: tiền tố của planner + số đếm riêng (RED-12). Task có trước khi có mã ngắn, và mọi task khi board còn bản cũ,
# là T-<id>. Mã này dùng ở mọi nơi: cửa sổ tmux, worktree, nhánh, log, state, commit. Lấy từ trường key của board, không
# tự ghép từ id. only_keys: lọc các dòng (stdin) là mã task, để không lẫn với cửa sổ, thư mục khác.
only_keys() { LC_ALL=C grep -E '^[A-Z][A-Z0-9]{0,3}-[0-9]+$'; }
is_task_id() { case "$1" in [Tt]-[0-9]*|[0-9]*) return 0 ;; esac; printf '%s\n' "$1" | only_keys >/dev/null; }

# Chuẩn hóa ID để gọi board: 42, T-42, t-42 thành 42; red-12 thành RED-12
norm_id() {
  local s="${1#[Tt]-}"
  case "$s" in
    ''|*[!0-9]*)
      s=$(printf '%s\n' "$1" | LC_ALL=C tr 'a-z' 'A-Z' | only_keys) || die "ID không hợp lệ: $1"
      printf '%s' "$s" ;;
    *) printf '%s' "$((10#$s))" ;;
  esac
}

# task_key ID: mã của task. Đưa số (hoặc T-<id>) thì hỏi board, vì task mới có mã khác. Đã có JSON của task thì dùng: prop key
task_key() {
  local id key=""
  id=$(norm_id "$1") || exit 1
  case "$id" in *[!0-9]*) printf '%s' "$id"; return ;; esac
  [ -n "$AHQ_DRY_RUN" ] || key=$(get_task "$id" 2>/dev/null | prop key 2>/dev/null)
  printf '%s' "${key:-T-$id}"
}

# set_prefix PLANNER CHỮ: đổi tiền tố mã task của planner trên board. Trả 1 nếu board không nhận chữ đó (lý do ở stderr),
# 2 nếu chưa tới được board hoặc board còn bản cũ.
set_prefix() {
  local err
  err=$(api PUT "prefixes/$(uri "$1")" "$(kv prefix "$2")" 2>&1 >/dev/null) && return 0
  case "$err" in
    *prefix_taken*) echo "Tiền tố $2 đã dùng cho $(printf '%s' "$err" | sed 's/.*prefix_taken: *//')" >&2; return 1 ;;
    *invalid_prefix*) echo "Tiền tố gồm 2 đến 4 chữ hoặc số, bắt đầu bằng chữ, không dấu" >&2; return 1 ;;
  esac
  return 2
}
# push_prefixes: gửi lại các tiền tố đã đặt mà board chưa nhận (state/prefix-wait: planner|CHỮ, mỗi dòng một planner)
push_prefixes() {
  local f="$HQ/state/prefix-wait" p x err rc left=""
  [ -s "$f" ] || return 0
  while IFS='|' read -r p x; do
    err=$(set_prefix "$p" "$x" 2>&1); rc=$?
    case "$rc" in
      0) log "Mã task của $p từ giờ là $x-<số>" ;;
      1) log "Không đặt được tiền tố $x cho $p: $err" ;;
      *) left="$left$p|$x"$'\n' ;;
    esac
  done < "$f"
  if [ -n "$left" ]; then printf '%s' "$left" > "$f.tmp" && mv "$f.tmp" "$f"; else rm -f "$f"; fi
}

# query_status STATUS -> JSON array các task
query_status() { api GET "tasks?status=$(uri "$1")"; }

get_task() { api GET "tasks/$(norm_id "$1")"; }

# Đọc một trường từ JSON task (stdin): prop KEY  (mảng in dạng a,b)
prop() {
  jq -r --arg p "$1" '.[$p] as $x
    | if $x == null then "" elif ($x|type) == "array" then ($x | map(tostring) | join(",")) else ($x|tostring) end'
}

# Mảnh JSON cho update_task
kv()  { jq -nc --arg k "$1" --arg v "$2" '{($k): $v}'; }               # chuỗi
kvb() { jq -nc --arg k "$1" --arg v "$2" '{($k): ($v == "true")}'; }   # boolean

# update_task ID JSON... (gộp nhiều mảnh JSON thành một PATCH)
update_task() {
  local id="$1"; shift
  api PATCH "tasks/$(norm_id "$id")" "$(printf '%s\n' "$@" | jq -sc 'add // {}')" >/dev/null
}

# set_status ID STATUS [TRẠNG_THÁI_HIỆN_TẠI]  (có tham số 3 thì trả 3 nếu task đã bị đổi trạng thái)
set_status() {
  if [ -n "$3" ]; then update_task "$1" "$(kv status "$2")" "$(kv expect_status "$3")"
  else update_task "$1" "$(kv status "$2")"; fi
}

# ---------- Git trên máy: khóa repo, epic, ghép task ----------
# macOS không có flock: khóa bằng mkdir, ghi PID chủ khóa để gỡ khóa của tiến trình đã chết.
# Mọi thao tác ghi lên repo (fetch, tạo nhánh, worktree add/remove, merge) chạy trong khóa.
# Khóa repo chỉ giữ vài giây. Push PR chạy hook test, build mất vài phút nên KHÔNG giữ khóa repo mà dùng hai khóa riêng:
#   pushlock-<dự án>: mỗi lúc một lượt push (không chạy nhiều bộ test cùng lúc)
#   epiclock-<dự án>-<epic>: worktree của epic đang được test, chưa được ghép thêm task hay dọn
# Luôn lấy theo thứ tự pushlock, epiclock, khóa repo để không chờ vòng tròn.
# take_lock TÊN SỐ_LẦN_THỬ MÔ_TẢ (mỗi lần 0,5 giây); drop_lock TÊN (chỉ gỡ khóa của chính tiến trình này)
take_lock() {
  local dir="$HQ/state/$1" i=0 owner
  until mkdir "$dir" 2>/dev/null; do
    owner=$(cat "$dir/pid" 2>/dev/null)
    if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then
      rm -rf "$dir"; continue
    fi
    # Thư mục khóa không có PID (vừa tạo, hoặc hỏng) quá 10 phút thì gỡ
    [ -z "$owner" ] && find "$HQ/state" -maxdepth 1 -name "$1" -mmin +10 -exec rm -rf {} + 2>/dev/null
    i=$((i + 1))
    [ "$i" -ge "$2" ] && { echo "Chờ $3 quá $(( $2 / 2 )) giây" >&2; return 1; }
    sleep 0.5
  done
  echo $$ > "$dir/pid"
}
drop_lock() { [ "$(cat "$HQ/state/$1/pid" 2>/dev/null)" = "$$" ] && rm -rf "$HQ/state/${1:?}"; return 0; }
REPO_LOCK_DEPTH=0
repo_lock() {
  if [ "$REPO_LOCK_DEPTH" -gt 0 ]; then REPO_LOCK_DEPTH=$((REPO_LOCK_DEPTH + 1)); return 0; fi
  # REPO_LOCK_MAX: dispatcher đặt thấp để không đứng chờ (việc dọn để lượt sau). Mặc định 10 phút.
  take_lock "lock-$PROJECT" "${REPO_LOCK_MAX:-1200}" "khóa repo $PROJECT" || return 1
  REPO_LOCK_DEPTH=1
}
repo_unlock() {
  [ "$REPO_LOCK_DEPTH" -gt 0 ] || return 0
  REPO_LOCK_DEPTH=$((REPO_LOCK_DEPTH - 1))
  [ "$REPO_LOCK_DEPTH" -eq 0 ] && rm -rf "$HQ/state/lock-$PROJECT"
  return 0
}

# Worktree tích hợp của epic (đang checkout epic/<tên>) của dự án đang nạp. Người dùng kiểm tra kết quả ở đây.
# worktrees/epic/<dự án>/<tên>: hai dự án có epic trùng tên (vd app và server trong một nhóm) không dùng chung worktree.
# Epic tạo trước khi đổi (worktrees/epic-<tên>) vẫn dùng chỗ cũ, nếu đó đúng là worktree của repo dự án này.
epic_wt() {
  local name="${1#epic/}" old c r
  old="$HQ/worktrees/epic-$name"
  if [ -d "$old" ] && [ -n "$REPO_DIR" ]; then
    c=$(git -C "$old" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
    r=$(git -C "$REPO_DIR" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
    [ -n "$c" ] && [ "$c" = "$r" ] && { printf '%s' "$old"; return; }
  fi
  printf '%s/worktrees/epic/%s/%s' "$HQ" "$PROJECT" "$name"
}

# ensure_epic TÊN: có nhánh epic/<tên> trên máy và worktree tích hợp. Chỉ fetch khi tạo mới.
# Hook git của repo (vd husky pre-push chạy test, build) chạy trong worktree epic khi ahq pr push từ đó, nên cần
# node_modules. File lock giống repo chính: mượn node_modules của repo chính (symlink, chỉ đọc), không cài gì.
# Epic đổi thư viện (file lock khác): cài riêng trong worktree, chỉ cài lại khi file lock đổi tiếp.
prep_node_modules() {
  local wt="$1" lock="" f hash stamp hp
  # Thư mục hook sinh ra lúc cài (vd husky: core.hooksPath=.husky/_, bị gitignore) chỉ có ở repo chính:
  # chép sang worktree, không thì git bỏ qua hook khi push
  hp=$(git -C "$REPO_DIR" config core.hooksPath 2>/dev/null)
  case "$hp" in
    ""|/*) ;;
    *) [ -d "$REPO_DIR/$hp" ] && [ ! -e "$wt/$hp" ] && mkdir -p "$(dirname "$wt/$hp")" && cp -R "$REPO_DIR/$hp" "$wt/$hp" ;;
  esac
  [ -f "$wt/package.json" ] || return 0
  for f in package-lock.json yarn.lock pnpm-lock.yaml; do [ -f "$wt/$f" ] && { lock="$f"; break; }; done
  [ -n "$lock" ] || return 0
  if [ -d "$REPO_DIR/node_modules" ] && cmp -s "$wt/$lock" "$REPO_DIR/$lock"; then
    [ -L "$wt/node_modules" ] && return 0
    [ -e "$wt/node_modules" ] && rm -rf "${wt:?}/node_modules"
    ln -s "$REPO_DIR/node_modules" "$wt/node_modules"
    return 0
  fi
  [ -L "$wt/node_modules" ] && rm -f "$wt/node_modules"
  hash=$(sha1_of "$wt/$lock")
  stamp="$wt/node_modules/.ahq-lock"
  [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$hash" ] && return 0
  echo "Thư viện của epic khác repo chính ($lock): cài node_modules trong $wt, lần đầu sẽ lâu hơn"
  # .npmrc của repo (registry riêng kèm quyền truy cập) thường bị gitignore nên worktree không có:
  # dùng thẳng file của repo chính làm cấu hình npm, không chép file chứa quyền truy cập sang worktree
  local rc=""
  [ -f "$REPO_DIR/.npmrc" ] && [ ! -f "$wt/.npmrc" ] && rc="$REPO_DIR/.npmrc"
  case "$lock" in
    package-lock.json) (cd "$wt" && ${rc:+env "npm_config_userconfig=$rc"} npm ci --no-audit --no-fund) ;;
    yarn.lock)         (cd "$wt" && ${rc:+env "npm_config_userconfig=$rc"} yarn install --frozen-lockfile) ;;
    pnpm-lock.yaml)    (cd "$wt" && ${rc:+env "npm_config_userconfig=$rc"} pnpm install --frozen-lockfile) ;;
  esac >&2 || { echo "Cài node_modules trong $wt thất bại" >&2; return 1; }
  printf '%s' "$hash" > "$stamp"
}

ensure_epic() {
  local name="${1#epic/}" wt err
  case "$name" in ''|*[!A-Za-z0-9._-]*) echo "Tên epic không hợp lệ: $1" >&2; return 1 ;; esac
  wt=$(epic_wt "$name")
  repo_lock || return 1
  if ! git -C "$REPO_DIR" show-ref --verify -q "refs/heads/epic/$name"; then
    if ! git -C "$REPO_DIR" fetch -q origin; then
      repo_unlock; echo "git fetch thất bại" >&2; return 1
    fi
    if git -C "$REPO_DIR" show-ref --verify -q "refs/remotes/origin/epic/$name"; then
      err=$(git -C "$REPO_DIR" branch -q "epic/$name" "origin/epic/$name" 2>&1)
    else
      err=$(git -C "$REPO_DIR" branch -q --no-track "epic/$name" "origin/$BASE_BRANCH" 2>&1)
    fi || { repo_unlock; echo "Không tạo được nhánh epic/$name: $err" >&2; return 1; }
    log "[$PROJECT] tạo epic/$name trên máy"
  fi
  if [ ! -d "$wt" ]; then
    git -C "$REPO_DIR" worktree prune 2>/dev/null
    mkdir -p "$(dirname "$wt")"
    if ! err=$(git -C "$REPO_DIR" worktree add -q "$wt" "epic/$name" 2>&1); then
      repo_unlock
      echo "Không tạo được worktree $wt: $err (nếu bạn đang checkout epic/$name ở thư mục repo, hãy chuyển sang nhánh khác)" >&2
      return 1
    fi
  fi
  repo_unlock
}

# ---------- Phụ thuộc giữa hai epic của cùng một repo ----------
# Task cùng epic: phụ thuộc Done là đủ (code đã ghép vào nhánh epic trên máy). Khác epic: nhánh của task tách từ epic
# khác nên chỉ có code kia sau khi epic kia MERGE vào nhánh chính. Khác dự án: Done là đủ (chỉ đọc repo kia).
# epic_has_task TÊN KEY: nhánh epic/<tên> trên máy đã có sẵn commit của task đó. Epic tách ra bằng ahq ship mang theo code của
# epic gốc, nên task trong đó không phải chờ epic gốc merge.
epic_has_task() {
  git -C "$REPO_DIR" log "refs/heads/epic/$1" -n 20 --format=%s --fixed-strings --grep="$2: " 2>/dev/null \
    | awk -v k="$2: " 'index($0, k) == 1 { f = 1 } END { exit !f }'
}
# cross_epics TASK_JSON (đã load_project của task): tên các epic khác, cùng dự án, mà task phụ thuộc vào (mỗi dòng một tên). Trả 1 nếu không đọc được board.
cross_epics() {
  local proj epic d dep e seen=" "
  proj=$(printf '%s' "$1" | prop project); epic=$(printf '%s' "$1" | prop epic); epic="${epic#epic/}"
  for d in $(printf '%s' "$1" | jq -r '.blocked_by[]?'); do
    dep=$(get_task "$d" 2>/dev/null) && [ -n "$dep" ] || return 1
    [ "$(printf '%s' "$dep" | prop project)" = "$proj" ] || continue
    e=$(printf '%s' "$dep" | prop epic); e="${e#epic/}"
    case "$e" in ''|"$epic"|*[!A-Za-z0-9._-]*) continue ;; esac
    case "$seen" in *" $e "*) continue ;; esac
    [ -n "$epic" ] && epic_has_task "$epic" "$(printf '%s' "$dep" | prop key)" && continue
    seen="$seen$e "; echo "$e"
  done
}
# tip_in_base COMMIT: nội dung các file mà commit đó sửa đã giống hệt trên origin/<nhánh chính> (merge tay, squash...).
# Trả 2 nếu git lỗi.
tip_in_base() {
  local files
  files=$(git -C "$REPO_DIR" diff --name-only "origin/$BASE_BRANCH...$1" 2>/dev/null) || return 2
  [ -n "$files" ] || return 0
  git -C "$REPO_DIR" diff --name-only -z "origin/$BASE_BRANCH...$1" \
    | xargs -0 git -C "$REPO_DIR" diff --quiet "origin/$BASE_BRANCH" "$1" -- || return 1
}
# fetch_base: lấy nhánh chính mới nhất. Không giữ khóa repo (chỉ đổi origin/<nhánh chính>), tối đa 30 giây.
fetch_base() { perl -e 'alarm 30; exec @ARGV' git -C "$REPO_DIR" fetch -q origin "$BASE_BRANCH" 2>/dev/null; }
# epic_merged TÊN: code của epic (dự án đang nạp) đã vào origin/<nhánh chính>. Không còn nhánh epic = đã merge và được dọn.
epic_merged() {
  local head="epic/$1" ref tip
  git -C "$REPO_DIR" rev-parse --git-dir >/dev/null 2>&1 || return 1
  if git -C "$REPO_DIR" show-ref --verify -q "refs/heads/$head"; then ref="refs/heads/$head"
  elif git -C "$REPO_DIR" show-ref --verify -q "refs/remotes/origin/$head"; then ref="refs/remotes/origin/$head"
  else return 0; fi
  tip=$(git -C "$REPO_DIR" rev-parse "$ref" 2>/dev/null) || return 1
  git -C "$REPO_DIR" merge-base --is-ancestor "$tip" "origin/$BASE_BRANCH" 2>/dev/null && return 0
  tip_in_base "$tip" && return 0
  # Squash rồi nhánh chính sửa tiếp cùng file: hỏi GitHub có PR đã merge đúng commit này không
  (cd "$REPO_DIR" && perl -e 'alarm 30; exec @ARGV' gh pr list --head "$head" --state merged --json headRefOid -q '.[].headRefOid' 2>/dev/null) | grep -qx "$tip"
}
# sync_epic_base TÊN: epic tạo trước khi epic kia merge thì đang đứng trên nhánh chính cũ. Epic chưa có commit riêng: kéo
# lên nhánh chính mới nhất. Trả 1 nếu epic đã có commit riêng (task phải tự ghép nhánh chính vào), 2 nếu git lỗi.
sync_epic_base() {
  local name="${1#epic/}" wt rc=0
  wt=$(epic_wt "$name")
  repo_lock || return 2
  fetch_base || { repo_unlock; return 2; }
  if ! git -C "$REPO_DIR" merge-base --is-ancestor "origin/$BASE_BRANCH" "epic/$name"; then
    if git -C "$REPO_DIR" merge-base --is-ancestor "epic/$name" "origin/$BASE_BRANCH"; then
      git -C "$wt" merge -q --ff-only "origin/$BASE_BRANCH" >/dev/null 2>&1 && log "[$PROJECT] kéo epic/$name lên $BASE_BRANCH mới nhất" || rc=2
    else rc=1; fi
  fi
  repo_unlock
  return $rc
}

# cleanup_task KEY STATUS BRANCH EPIC: xóa worktree của task, và nhánh task nếu đã squash vào epic.
# Task không có epic giữ nhánh (đó là kết quả). Chỉ xóa đánh dấu khi đã dọn sạch, lỗi thì lượt sau thử lại.
# Transcript của worker (~/.claude/projects/...-worktrees-<mã task>) vẫn giữ: ahq reject tạo lại worktree cùng đường dẫn và resume được.
cleanup_task() {
  local key="$1" st="$2" br="$3" ep="$4" wt="$HQ/worktrees/$1" err="" e wl
  repo_lock || return 1
  if [ -d "$wt" ]; then
    e=$(git -C "$REPO_DIR" worktree remove --force --force "$wt" 2>&1) || err="$e"
    # Thư mục không còn là worktree đăng ký (hỏng, hoặc đã prune): xóa thẳng
    # (chỉ khi git chạy được: git lỗi, vd macOS chặn quyền repo, thì để lượt sau)
    if [ -d "$wt" ] && wl=$(git -C "$REPO_DIR" worktree list --porcelain 2>/dev/null); then
      printf '%s\n' "$wl" | grep -qxF "worktree $wt" || rm -rf "$wt"
    fi
  fi
  if [ "$st" = Done ] && [ -n "$ep" ] && [ -n "$br" ] && git -C "$REPO_DIR" show-ref --verify -q "refs/heads/$br"; then
    e=$(git -C "$REPO_DIR" branch -D -q "$br" 2>&1) || err="$err $e"
  fi
  repo_unlock
  if [ -d "$wt" ] || { [ "$st" = Done ] && [ -n "$ep" ] && [ -n "$br" ] && git -C "$REPO_DIR" show-ref --verify -q "refs/heads/$br"; }; then
    log "$key dọn chưa xong, lượt sau thử lại: $(printf '%s' "$err" | tr '\n' ' ' | cut -c1-300)"
    return 1
  fi
  rm -f "$HQ/state/$key.id" "$HQ/state/$key.summary" "$HQ/state/$key.conflicts" "$HQ/state/$key.hookfail" "$HQ/state/$key.runner" "$HQ/state/$key.pid" "$HQ/state/$key.orphan" "$HQ/state/$key.maxturns" "$HQ/state/$key.waitmerge" "$HQ/state/$key.syncbase"
  log "$key dọn worktree ($st)"
}

# kick [GIÂY_CHỜ]: chạy dispatcher ngay (nền) để task tiếp theo không phải chờ tới lượt launchd.
# Worker gọi kèm thời gian chờ để cửa sổ tmux của nó đóng trước (không chiếm chỗ).
kick() {
  [ -n "$AHQ_NO_KICK$AHQ_DRY_RUN" ] && return 0
  ( nohup /bin/bash -c 'sleep "$1"; exec /bin/bash "$2" kick' kick "${1:-0}" "$HQ/dispatcher.sh" >/dev/null 2>&1 & ) >/dev/null 2>&1
  return 0
}

# Chế độ kiểm tra của worker (WORKER_CHECKS trong config.env): fast = không test/lint/build (đang phát triển,
# làm task cho nhanh), full = chạy test, lint, build trước khi báo xong (mặc định)
checks_mode() { [ "${WORKER_CHECKS:-full}" = fast ] && echo fast || echo full; }

# ---------- Hết giới hạn sử dụng Claude ----------
# state/claude-limit chứa thời điểm (epoch) được chạy worker Claude trở lại. Hết hạn thì tự xóa.
claude_limited() {
  local f="$HQ/state/claude-limit" until
  [ -f "$f" ] || return 1
  until=$(head -n1 "$f" 2>/dev/null)
  [ "$until" -gt "$(date +%s)" ] 2>/dev/null && return 0
  rm -f "$f"; return 1
}
# ---------- Mất đăng nhập Claude ----------
# state/claude-logout có nghĩa là Claude trên máy hết đăng nhập: không mở worker Claude, giữ tin của planner lại, và báo
# thẳng cho người dùng bằng alert_user (planner cũng mất đăng nhập nên không nhắn được). Nội dung là trạng thái đăng nhập lúc mất ("1|hạn").
# claude_login: "1|hạn" đang đăng nhập (hạn trống nếu Claude Code không cho biết), "0|" chưa đăng nhập, không in gì nếu không rõ
claude_login() {
  claude auth status 2>/dev/null </dev/null | python3 -c 'import json, sys
try: d = json.load(sys.stdin)
except ValueError: sys.exit()
if isinstance(d.get("loggedIn"), bool): print("%d|%s" % (d["loggedIn"], d.get("loginExpiresAt") or ""))' 2>/dev/null
}
claude_logout_mark() {
  local f="$HQ/state/claude-logout"
  # Nhiều worker cùng lỗi một lúc: chỉ một worker tạo được file nên chỉ nhắn một lần
  if ( set -C; claude_login > "$f" ) 2>/dev/null; then
    log "Claude hết đăng nhập: tạm dừng worker Claude"
    alert_user login "Claude trên máy đã hết đăng nhập: planner và worker dừng, task đang dở được giữ nguyên. Ở máy, mở app Agent HQ > Cài đặt > Đăng nhập lại, hoặc gõ /login trong một planner. Xong thì tự chạy tiếp."
  else touch "$f"; fi
}
claude_logout_clear() {
  [ -f "$HQ/state/claude-logout" ] || return 0
  rm -f "$HQ/state/claude-logout"
  alert_clear login
  notify -q "✅ Claude đã đăng nhập lại, worker chạy tiếp các task đang dở."
}
# Đang dừng vì mất đăng nhập. Sau 30 phút cho thử lại một lượt: lỗi 401 có thể do phía Claude chứ không phải hết hạn
claude_logged_out() { [ -n "$(find "$HQ/state" -maxdepth 1 -name claude-logout -mmin -30 2>/dev/null)" ]; }
# Dispatcher gọi mỗi lượt (dưới 0,1 giây): biết mất đăng nhập cả khi không có worker nào chạy, biết lúc đăng nhập lại, và nhắc trước
claude_login_watch() {
  local f="$HQ/state/claude-logout" maybe="$HQ/state/claude-logout.maybe" warned="$HQ/state/claude-login-warned" now st note
  command -v claude >/dev/null || return 0
  now=$(claude_login); [ -n "$now" ] || return 0
  # out: chưa đăng nhập hoặc quá hạn; soon + câu nhắc: hết trong vòng một ngày (có thể hết sớm hơn hạn tới 3 ngày); ok
  st=$(python3 -c 'import sys, datetime as d
ok, until = sys.argv[1].split("|", 1)
try: t = d.datetime.fromisoformat(until.replace("Z", "+00:00"))
except ValueError: t = None
left = (t - d.datetime.now(d.timezone.utc)).total_seconds() / 3600 if t else 1e9
if ok == "0" or left <= 0: print("out")
elif left <= 96: print("soon", ("còn khoảng %d giờ" % (left - 72) if left > 73 else "có thể hết bất cứ lúc nào") + ", chậm nhất " + t.astimezone().strftime("%H:%M %d/%m"))
else: print("ok")' "$now" 2>/dev/null)
  if [ "$st" = out ]; then
    # Hai lượt liền mới tính là mất: lúc đang đăng nhập lại có thể thấy "chưa đăng nhập" trong chốc lát
    if [ -f "$f" ] || [ -f "$maybe" ]; then rm -f "$maybe"; claude_logout_mark; else touch "$maybe"; fi
    return 0
  fi
  rm -f "$maybe"
  [ ! -f "$f" ] || [ "$now" = "$(cat "$f")" ] || claude_logout_clear
  note="${st#soon }"
  if [ "$note" != "$st" ] && [ ! -f "$f" ] && [ "$(cat "$warned" 2>/dev/null)" != "$now" ]; then
    printf '%s\n' "$now" > "$warned"
    note="Đăng nhập Claude trên máy sắp hết hạn: $note. Hết hạn là planner và worker dừng. Khi ngồi máy, mở app Agent HQ > Cài đặt > Đăng nhập lại, hoặc gõ /login trong một planner."
    notify_one "⚠️ $note Bạn không tự đăng nhập được: nhắn người dùng câu này ngay, kèm công cụ PushNotification." || alert_user login "$note"
  fi
  return 0
}
# limit_reset_epoch "You've hit your 5-hour limit · resets 11:40pm (Asia/Saigon)": thời điểm reset (epoch).
# Câu báo có thể kèm ngày ("resets Dec 12, 5am"). Không đọc được thì 30 phút nữa.
ahq_tz() { ( [ -n "$tz" ] && export TZ="$tz"; "$@" ); }   # chạy lệnh theo múi giờ $tz của nơi gọi
limit_reset_epoch() {
  local text="$1" now tz mon day h m ap t
  now=$(date +%s)
  tz=$(printf '%s' "$text" | sed -nE 's/.*\((UTC|[A-Za-z_]+\/[A-Za-z_\/]+)\).*/\1/p')
  if [[ "$text" =~ resets[[:space:]]+(([A-Z][a-z]{2})[[:space:]]+([0-9]{1,2}),?[[:space:]]+)?([0-9]{1,2})(:([0-9]{2}))?[[:space:]]*(am|pm) ]]; then
    mon="${BASH_REMATCH[2]}"; day="${BASH_REMATCH[3]}"; h=$((10#${BASH_REMATCH[4]})); m="${BASH_REMATCH[6]:-00}"; ap="${BASH_REMATCH[7]}"
    [ "$ap" = pm ] && [ "$h" -lt 12 ] && h=$((h + 12))
    [ "$ap" = am ] && [ "$h" -eq 12 ] && h=0
    [ -n "$tz" ] || tz="$TZ"
    if [ -n "$mon" ]; then
      mon=$(awk -v m="$mon" 'BEGIN { printf "%02d", (index("JanFebMarAprMayJunJulAugSepOctNovDec", m) + 2) / 3 }')
      day=$(printf '%02d' "$((10#$day))")
      t=$(ahq_tz epoch_of "$(date +%Y)-$mon-$day $h:$m:00")
      [ -n "$t" ] && [ "$t" -lt $((now - 86400)) ] && t=$(ahq_tz epoch_of "$(( $(date +%Y) + 1 ))-$mon-$day $h:$m:00")
    else
      t=$(ahq_tz epoch_of "$(ahq_tz date +%Y-%m-%d) $h:$m:00")
      [ -n "$t" ] && [ "$t" -le "$now" ] && t=$((t + 86400))
    fi
  fi
  [ -n "$t" ] && [ "$t" -gt "$now" ] 2>/dev/null && { echo $((t + 60)); return; }
  echo $((now + 1800))
}

# epic_check_done DỰ_ÁN EPIC: hết task mở trong epic thì báo người dùng (một lần cho mỗi đợt)
epic_check_done() {
  local proj="$1" epic="$2" name flag left list
  name="${epic#epic/}"; flag="$HQ/state/epic-$proj-$name.done"
  list=$(api GET "tasks?project=$(uri "$proj")") || return 0
  left=$(printf '%s' "$list" | jq --arg e "$epic" '[.[] | select(.epic == $e) | select(.status != "Done" and .status != "Cancelled")] | length')
  if [ "$left" = "0" ]; then
    [ -f "$flag" ] && return 0
    touch "$flag"
    log "[$proj] $epic dev xong"
    if [ "${AUTO_PR:-1}" = 1 ] && [ "${AUTO_MERGE:-0}" = 1 ]; then
      notify -q "✅ [$proj] $epic dev xong, đang tạo PR vào $BASE_BRANCH và sẽ tự merge khi PR merge được (AUTO_MERGE=1). Conflict, check lỗi thì tự tạo task sửa (tối đa 3 vòng mỗi lần nhánh chính đổi)."
    elif [ "${AUTO_PR:-1}" = 1 ]; then
      notify "✅ [$proj] $epic dev xong, đang tạo PR vào $BASE_BRANCH (không tự merge). Tab Epic: Mở PR để merge; PR chưa merge được thì Kiểm tra, Sửa."
    else
      notify "✅ [$proj] $epic dev xong. Kiểm tra ở $(epic_wt "$name") (hoặc tab Epic trong app), rồi tạo PR: ahq pr $name --project $proj"
    fi
  else
    rm -f "$flag"
  fi
}

# hook_fail_task ID KEY EPIC_NAME TASK_WT OUTPUT: hook git của repo (vd husky pre-commit chạy eslint) chặn commit ghép
# task vào epic. Trả task về worker kèm đúng các dòng lỗi; lặp quá 2 lần thì hỏi người dùng.
hook_fail_task() {
  local id="$1" key="$2" ename="$3" twt="$4" out="$5" n errs
  # Chỉ giữ dòng lỗi (eslint " error ", tsc "error TS", vitest FAIL) kèm dòng tên file đứng trước; không có thì lấy đuôi log
  # Đường dẫn trong worktree epic đổi thành đường dẫn tương đối (worker sửa trong worktree của nó)
  errs=$(printf '%s\n' "$out" | sed -e 's/\x1b\[[0-9;]*m//g' -E -e 's#^.*/worktrees/epic/[^/]+/[^/]+/##' | awk '
    /^\/|^[A-Za-z0-9_.@-]+\/[^ ]+\.[A-Za-z]+$/ { file=$0; next }
    /✖|husky - / { print; next }
    / error |error TS[0-9]+|FAIL / { if (file != "" && file != shown) { print file; shown=file } print }' | head -n 40)
  [ -n "$errs" ] || errs=$(printf '%s\n' "$out" | sed 's/\x1b\[[0-9;]*m//g' | tail -n 30)
  n=$(( $(cat "$HQ/state/$key.hookfail" 2>/dev/null || echo 0) + 1 ))
  echo "$n" > "$HQ/state/$key.hookfail"
  if [ "$n" -gt 2 ]; then
    update_task "$id" "$(kv question "Ghép $key vào epic/$ename bị hook git của repo chặn $n lần (lint, test...). Lỗi:
$errs
Sửa tay trong $twt rồi chạy: ahq merge $key")" "$(kv status "Needs approval")" "$(kvb escalated false)"
    echo "$key: hook chặn ghép vào epic lần $n -> Needs approval"
  else
    update_task "$id" "$(kv answer "Ghép vào epic/$ename bị hook git của repo (pre-commit) chặn vì lỗi dưới đây. Sửa trong worktree của bạn, chạy lại lệnh lint/test liên quan tới khi sạch lỗi (node_modules đã có sẵn, không cài gì), commit, rồi chạy: ahq finish $key \"tóm tắt\"
$errs")" "$(kv status Resume)"
    echo "$key: hook chặn ghép vào epic -> Resume (trả worker sửa lỗi lint/test)"
  fi
  log "$key hook chặn ghép vào epic/$ename (lần $n)"
}

# merge_into_epic ID: chờ epic đẩy PR xong (nếu đang đẩy) rồi ghép. Planner đổi epic của task trong lúc chờ thì lấy lại khóa.
merge_into_epic() {
  local task epic rc=9 n=0 lk
  while [ "$rc" = 9 ] && [ "$n" -lt 3 ]; do
    n=$((n + 1)); lk=""
    task=$(get_task "$1") || return 1
    epic=$(printf '%s' "$task" | prop epic)
    load_project "$(printf '%s' "$task" | prop project)"
    if [ -n "$epic" ]; then
      lk="epiclock-$PROJECT-${epic#epic/}"
      take_lock "$lk" 1800 "$epic đẩy PR xong" || return 1
    fi
    merge_into_epic_run "$1" "$epic"; rc=$?
    [ -z "$lk" ] || drop_lock "$lk"
  done
  [ "$rc" = 9 ] && rc=1
  return $rc
}
# is_trial TASK_JSON: task POC (spec có dòng "POC: ..."): làm ra cho người dùng xem hoặc để tìm hiểu, không ghép, không PR
is_trial() { printf '%s' "$1" | prop spec | grep -qE '^[[:space:]*-]*POC[*]*:'; }

# merge_into_epic_run ID EPIC_ĐANG_KHÓA: squash-merge nhánh task vào epic/<x> trên máy và tự đổi trạng thái task.
# Trả 0 khi Done, 2 khi trả về worker hoặc cần người xem, 1 khi lỗi, 9 khi task vừa bị đổi sang epic khác.
merge_into_epic_run() {
  local id key task name epic branch proj ename wt twt summary sha n err
  id=$(norm_id "$1")
  task=$(get_task "$id") || return 1
  key=$(printf '%s' "$task" | prop key)
  name=$(printf '%s' "$task" | prop name)
  epic=$(printf '%s' "$task" | prop epic)
  [ "$epic" = "$2" ] || return 9
  branch=$(printf '%s' "$task" | prop branch)
  proj=$(printf '%s' "$task" | prop project)
  load_project "$proj"
  twt="$HQ/worktrees/$key"
  summary=$(cat "$HQ/state/$key.summary" 2>/dev/null)

  # Task POC: giữ nhánh trên máy (người dùng duyệt thì task thật lấy từ đó), không ghép, không PR
  if is_trial "$task"; then
    if [ -d "$twt" ] && [ -n "$(git -C "$twt" status --porcelain)" ]; then
      git -C "$twt" add -A && git -C "$twt" -c core.hooksPath=/dev/null commit -q -m "$key: bản POC, chưa ghép" \
        || { echo "$key: không lưu được bản POC vào nhánh $branch" >&2; return 1; }
    fi
    rm -f "$HQ/state/$key.conflicts" "$HQ/state/$key.hookfail"
    update_task "$id" "$(kv epic "")" "$(kv status Done)" || return 1
    log "$key xong bản POC (nhánh $branch, không ghép)"
    echo "$key xong bản POC: giữ ở nhánh $branch, không ghép, không tạo PR"
    [ -z "$epic" ] || epic_check_done "$proj" "$epic"
    return 0
  fi

  [ -n "$branch" ] && git -C "$REPO_DIR" show-ref --verify -q "refs/heads/$branch" \
    || { echo "$key: không thấy nhánh '$branch' trên máy" >&2; return 1; }
  if [ -d "$twt" ] && [ -n "$(git -C "$twt" status --porcelain)" ]; then
    update_task "$id" "$(kv answer "Worktree còn thay đổi chưa commit. Commit hết (git add -A && git commit -m ...), rồi chạy lại: ahq finish $key \"tóm tắt\"")" "$(kv status Resume)"
    echo "$key còn thay đổi chưa commit -> Resume"; return 2
  fi
  if [ -z "$epic" ]; then
    set_status "$id" Done
    echo "$key xong trên nhánh $branch (không có epic). Tạo PR: ahq pr $key"; return 0
  fi

  ename="${epic#epic/}"
  ensure_epic "$ename" || return 1
  wt=$(epic_wt "$ename")
  if [ -z "$(git -C "$REPO_DIR" rev-list "epic/$ename..$branch" 2>/dev/null)" ]; then
    update_task "$id" "$(kv question "Nhánh $branch không có commit nào mới so với epic/$ename. Worker chưa commit, hoặc task không cần sửa gì? Xem log rồi: ahq merge $key / ahq answer $key \"...\"")" \
      "$(kv status "Needs approval")" "$(kvb escalated false)"
    echo "$key không có commit mới -> Needs approval"; return 2
  fi

  repo_lock || return 1
  if [ -n "$(git -C "$wt" status --porcelain --untracked-files=no)" ]; then
    repo_unlock
    update_task "$id" "$(kv question "Worktree epic $wt đang có thay đổi chưa commit (có thể do sửa tay), nên chưa ghép $key. Commit hoặc bỏ các thay đổi đó rồi chạy: ahq merge $key")" \
      "$(kv status "Needs approval")" "$(kvb escalated false)"
    echo "$key: worktree epic chưa sạch -> Needs approval"; return 2
  fi
  # Nhánh task có commit merge (task ghép nhánh chính, giải conflict): ghép vào epic bằng merge thật để epic
  # giữ nhánh chính làm tổ tiên, không thì PR epic vẫn conflict trên GitHub
  if [ -n "$(git -C "$REPO_DIR" rev-list --merges "epic/$ename..$branch" 2>/dev/null)" ]; then
    if git -C "$wt" merge -q --no-ff -m "$key: $name" ${summary:+-m "$summary"} "$branch" >/dev/null 2>&1; then
      sha=$(git -C "$wt" rev-parse --short HEAD)
      repo_unlock
      rm -f "$HQ/state/$key.summary" "$HQ/state/$key.conflicts" "$HQ/state/$key.hookfail"
      set_status "$id" Done
      log "$key ghép vào epic/$ename bằng merge ($sha)"
      echo "$key đã ghép vào epic/$ename bằng merge ($sha) -> Done"
      epic_check_done "$proj" "$epic"
      return 0
    fi
    git -C "$wt" merge --abort 2>/dev/null; git -C "$wt" reset -q --hard HEAD
    repo_unlock
    update_task "$id" "$(kv answer "Epic có task khác ghép vào trong lúc bạn giải conflict. Ghép epic mới nhất vào nhánh này: git merge epic/$ename (giải conflict nếu có, git add, git commit --no-edit), KHÔNG rebase, rồi chạy: ahq finish $key \"tóm tắt\"")" \
      "$(kv status Resume)"
    echo "$key conflict khi ghép bằng merge -> Resume (git merge epic/$ename)"
    return 2
  fi
  if git -C "$wt" merge --squash -q "$branch" >/dev/null 2>&1; then
    if ! git -C "$wt" diff --cached --quiet; then
      if ! err=$(git -C "$wt" commit -q -m "$key: $name" ${summary:+-m "$summary"} 2>&1); then
        git -C "$wt" reset -q --hard HEAD
        repo_unlock
        hook_fail_task "$id" "$key" "$ename" "$twt" "$err"
        return 2
      fi
    fi
    sha=$(git -C "$wt" rev-parse --short HEAD)
    repo_unlock
    rm -f "$HQ/state/$key.summary" "$HQ/state/$key.conflicts" "$HQ/state/$key.hookfail"
    set_status "$id" Done
    log "$key ghép vào epic/$ename ($sha)"
    echo "$key đã ghép vào epic/$ename ($sha) -> Done"
    epic_check_done "$proj" "$epic"
    return 0
  fi

  # Conflict: trả worktree epic về như cũ (trước đó đã sạch)
  git -C "$wt" reset -q --hard HEAD
  repo_unlock
  n=$(( $(cat "$HQ/state/$key.conflicts" 2>/dev/null || echo 0) + 1 ))
  echo "$n" > "$HQ/state/$key.conflicts"
  if [ "$n" -gt 2 ]; then
    update_task "$id" "$(kv question "Ghép $key vào epic/$ename bị conflict $n lần. Sửa tay trong $twt (rebase lên epic/$ename) rồi chạy: ahq merge $key")" \
      "$(kv status "Needs approval")" "$(kvb escalated false)"
    echo "$key conflict lần $n -> Needs approval"
  else
    update_task "$id" "$(kv answer "Ghép vào epic/$ename bị conflict vì task khác đã ghép trước. Rebase lên epic mới nhất: git rebase epic/$ename, giải quyết conflict, kiểm tra lại theo dòng Kiểm tra, commit, rồi chạy: ahq finish $key \"tóm tắt\"")" \
      "$(kv status Resume)"
    echo "$key conflict -> Resume (rebase lên epic/$ename)"
  fi
  return 2
}

# ---------- Báo tin ----------
# Hai đường riêng:
#   notify "tin"     mọi sự kiện của hệ thống -> khung chat planner (lib/planner-events.py), planner tự xử lý.
#                    Ghi "[dự án]" ở đầu tin để đúng planner nhận; không ghi thì mọi planner nhận.
#   notify -q "tin"  hệ thống đang tự lo, planner chỉ cần biết: không nhắn riêng, đi kèm tin sau.
#   notify_one "tin" chỉ một planner đang mở nhận: tin chung của cả máy, để người dùng không bị mỗi planner nhắn một lần.
#   alert_user KHÓA "tin"   báo thẳng người dùng, chỉ khi planner không nói được (Claude mất đăng nhập, chính planner đứng):
#                    thông báo và thanh bên của app, dải đỏ trên web board, tới khi alert_clear KHÓA.
#                    Việc cần người dùng quyết thì planner tự hỏi trong khung chat, kèm PushNotification.
planner_env() {
  local p
  export HQ AHQ_URL AHQ_TMUX_P AHQ_TMUX_W MAX_WORKERS ESCALATE_AFTER_MIN IDLE_AFTER_MIN SILENT_AFTER_MIN LONG_AFTER_MIN SHIP_AFTER_MIN AUTO_MERGE
  PLANNER_MAP=$(for p in $(project_names); do printf '%s=%s\n' "$p" "$(planner_of "$p")"; done)
  PROJECT_DIRS=$(projects_list | awk -F'|' '{ print $1 "=" ($3 == "" ? "main" : $3) "=" $2 }')
  export PLANNER_MAP PROJECT_DIRS
}
notify() {
  local proj mode=add
  [ "$1" = -q ] && { mode=add-quiet; shift; }
  log "$*"
  [ -n "$AHQ_DRY_RUN" ] && return 0
  proj=$(printf '%s\n' "$*" | sed -n '1s/^[^[]*\[\([^]]*\)\].*/\1/p')
  ( planner_env; python3 "$HQ/lib/planner-events.py" "$mode" "$proj" "$*" ) 2>>"$HQ/logs/agent-hq.log" || log "Không xếp được tin cho planner"
  return 0
}
# planner_sync: đọc thay đổi trên board, tìm chỗ đứng việc, gửi mọi tin đang chờ cho planner. Dispatcher gọi mỗi lượt.
planner_sync() {
  [ -n "$AHQ_DRY_RUN" ] && return 0
  # Token qua stdin, không đưa vào biến môi trường hay tham số
  ( planner_env; printf '%s\n' "$AHQ_TOKEN" | python3 "$HQ/lib/planner-events.py" sync 2>>"$HQ/logs/agent-hq.log" )
  return 0
}
notify_one() {
  local p open
  open=$(tmux_p list-windows -t planner -F '#W' 2>/dev/null)
  for p in $(project_names); do
    printf '%s\n' "$open" | grep -qxF -- "$(planner_of "$p")" || continue
    log "$*"
    [ -n "$AHQ_DRY_RUN" ] && return 0
    ( planner_env; python3 "$HQ/lib/planner-events.py" add "$p" "$*" ) 2>>"$HQ/logs/agent-hq.log"; return
  done
  return 1
}
alert_user() {
  log "báo người dùng: $2"
  [ -n "$AHQ_DRY_RUN" ] && return 0
  mkdir -p "$HQ/state/alerts" && printf '%s\n' "$2" > "$HQ/state/alerts/.$1" && mv "$HQ/state/alerts/.$1" "$HQ/state/alerts/$1"
}
alert_clear() { rm -f "$HQ/state/alerts/$1"; }
alerts_json() { local f; for f in "$HQ"/state/alerts/*; do [ -f "$f" ] && jq -Rs 'rtrimstr("\n")' "$f"; done | jq -sc .; }

# Máy có thể có nhiều bản codex (Homebrew, nvm...) và PATH trong tmux khác terminal: chọn bản mới nhất,
# hoặc theo CODEX_BIN trong config.env
codex_bin() {
  if [ -n "$CODEX_BIN" ]; then echo "$CODEX_BIN"; return; fi
  local c v best="" bestv=""
  while IFS= read -r c; do
    [ -x "$c" ] || continue
    v=$("$c" --version 2>/dev/null | awk '{print $NF}')
    [ -n "$v" ] || continue
    if [ -z "$bestv" ] || [ "$(printf '%s\n%s\n' "$bestv" "$v" | sort -V | tail -n1)" != "$bestv" ]; then
      best="$c"; bestv="$v"
    fi
  done < <({ which -a codex 2>/dev/null; ls -d "$HOME"/.nvm/versions/node/*/bin/codex 2>/dev/null; } | awk '!seen[$0]++')
  echo "${best:-codex}"
}

# Model mặc định của Codex trên máy: dòng model = "..." ở đầu config.toml (trước mục [..] đầu tiên)
codex_default_model() {
  awk '/^\[/{exit} /^[[:space:]]*model[[:space:]]*=/{sub(/^[^=]*=[[:space:]]*"/,""); sub(/".*/,""); print; exit}' \
    "${CODEX_HOME:-$HOME/.codex}/config.toml" 2>/dev/null
}

# Thứ tự mức suy luận (Claude: low..max; Codex có thêm ultra ở một số model)
EFFORT_ORDER="low medium high xhigh max ultra"

# effort_up MỨC: nấc suy luận kế tiếp (low -> medium ... max -> ultra). Model không có nấc đó thì effort_fit hạ xuống sau.
effort_up() {
  local prev="" e
  for e in $EFFORT_ORDER; do
    [ "$prev" = "$1" ] && { printf '%s' "$e"; return; }
    prev="$e"
  done
  printf '%s' "$1"
}

# Bảng ghép khi bật công tắc WORKER_PROVIDER=codex, theo điểm coding BenchLM (12/2026): Fable 92.3 > Astra 88.6 ≈ Opus 88.1
# > Sonnet 86.3 > Sol 81.0 >> Haiku 68.6 > Luna 61.6. codex_map ALIAS in "<dòng Codex> <tăng nấc suy luận 0|1>":
# model Codex kém hơn model Claude tương ứng thì tăng mức suy luận một nấc.
codex_map() {
  case "$1" in haiku) echo "luna 1" ;; sonnet) echo "sol 1" ;; opus) echo "astra 0" ;; esac
}

# codex_for ALIAS: slug model Codex tương ứng (bản mới nhất của dòng trong danh sách Codex); trống = model mặc định của Codex.
codex_for() {
  local fam slug cache="$HQ/state/codex-models.json"
  fam=$(codex_map "$1" | cut -d' ' -f1); [ -n "$fam" ] || return 0
  [ -s "$cache" ] || "$HQ/bin/ahq" models >/dev/null 2>&1
  slug=$(jq -r --arg f "-$fam" '[.[]? | select(.slug | endswith($f)) | .slug][0] // empty' "$cache" 2>/dev/null)
  printf '%s' "$slug"
}

# effort_fit MỨC "các mức được hỗ trợ": giữ mức nếu được hỗ trợ, nếu không lấy mức cao nhất được hỗ trợ mà không vượt quá
effort_fit() {
  local want="$1" supported=" $2 " e best=""
  for e in $EFFORT_ORDER; do
    case "$supported" in *" $e "*) best="$e" ;; esac
    [ "$e" = "$want" ] && break
  done
  printf '%s' "${best:-${2%% *}}"
}

# Các mức suy luận model Codex hỗ trợ (từ state/codex-models.json; không rõ thì low..xhigh)
codex_efforts() {
  local e
  e=$(jq -r --arg s "$1" '.[]? | select(.slug == $s) | .efforts | join(" ")' "$HQ/state/codex-models.json" 2>/dev/null)
  printf '%s' "${e:-low medium high xhigh}"
}

# Bảng alias Claude -> model thật (sonnet -> claude-sonnet-5-5), lấy từ sự kiện init của các lần chạy worker.
# Chưa có thì dựng lại từ log cũ.
claude_models() {
  local f="$HQ/state/claude-models.json"
  if [ ! -s "$f" ]; then
    grep -h '"subtype":"init"' "$HQ"/logs/*.jsonl 2>/dev/null | jq -R -r 'fromjson? | .model // empty' \
      | jq -R -s -c 'split("\n") | map(select(test("^claude-(haiku|sonnet|opus)-")))
          | map({key: (capture("^claude-(?<a>[a-z]+)-").a), value: .}) | sort_by(.value)
          | reduce .[] as $m ({}; .[$m.key] = $m.value)' > "$f.tmp" 2>/dev/null && mv "$f.tmp" "$f"
  fi
  cat "$f" 2>/dev/null || echo '{}'
}

# remember_claude_model ALIAS ID: ghi lại; trả 0 nếu có thay đổi
remember_claude_model() {
  local f="$HQ/state/claude-models.json" cur
  case "$1" in haiku|sonnet|opus) ;; *) return 1 ;; esac
  [ -n "$2" ] || return 1
  cur=$(claude_models)
  [ "$(printf '%s' "$cur" | jq -r --arg a "$1" '.[$a] // ""')" = "$2" ] && return 1
  printf '%s' "$cur" | jq -c --arg a "$1" --arg m "$2" '.[$a] = $m' > "$f.tmp" && mv "$f.tmp" "$f"
}

# claude_probe ALIAS: model thật alias đang trỏ tới (sự kiện init của Claude Code). Chế độ --bare (không hook,
# plugin, MCP), không công cụ, prompt 1 ký tự, dừng ngay khi có init: một lần gọi rất ngắn.
claude_probe() {
  local out pid i model=""
  out=$(mktemp "${TMPDIR:-/tmp}/ahq-probe.XXXXXX") || return 1
  ( cd "$HQ/state" && exec claude -p "x" --model "$1" --bare --strict-mcp-config --tools "" --max-turns 1 \
      --no-session-persistence --output-format stream-json --verbose >"$out" 2>/dev/null ) &
  pid=$!
  for i in $(seq 1 200); do
    model=$(grep -m1 '"subtype":"init"' "$out" 2>/dev/null | jq -r '.model // empty' 2>/dev/null)
    [ -n "$model" ] && break
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.1
  done
  kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
  rm -f "$out"
  printf '%s' "$model"
}

# claude_start_gap MODEL: dùng lại cache prompt giữa các worker Claude cùng model. Phần đầu prompt của Claude Code (công cụ,
# system prompt: khoảng 26 nghìn token) giống nhau giữa các worker. Khi cache nguội, worker đầu tiên chạy ngay và tạo cache;
# các worker khởi động trong WORKER_START_GAP giây (mặc định 5) sau nó chờ đến đúng mốc đó rồi cùng chạy, đọc từ cache
# (rẻ hơn khoảng 10 lần). Cache còn nóng (có worker cùng model khởi động trong WORKER_CACHE_WARM giây, mặc định 240) thì
# chạy ngay. Khóa mkdir chỉ giữ lúc đọc/ghi mốc, không giữ khi chờ.
claude_start_gap() {
  local gap="${WORKER_START_GAP:-5}" warm="${WORKER_CACHE_WARM:-240}" lock="$HQ/state/claude-start.lock"
  local first="$HQ/state/claude-start.$1" last="$HQ/state/claude-used.$1" now f l wait=0 i=0 got=1
  [ "$gap" -gt 0 ] 2>/dev/null || return 0
  until mkdir "$lock" 2>/dev/null; do
    # Khóa bỏ lại do worker bị tắt giữa chừng: quá 1 phút thì gỡ
    [ -n "$(find "$lock" -maxdepth 0 -mmin +1 2>/dev/null)" ] && rmdir "$lock" 2>/dev/null
    i=$((i + 1)); [ "$i" -gt 400 ] && { got=""; break; }   # chờ quá ~80 giây: đi tiếp, không giữ khóa
    sleep 0.2
  done
  now=$(date +%s); f=$(cat "$first" 2>/dev/null || echo 0); l=$(cat "$last" 2>/dev/null || echo 0)
  if [ $((now - f)) -lt "$gap" ]; then
    wait=$((f + gap - now))        # worker đầu đang tạo cache: chờ tới mốc của nó
    [ "$wait" -gt "$gap" ] && wait="$gap"   # mốc ở tương lai (đồng hồ bị chỉnh lùi): chờ tối đa gap
  elif [ $((now - l)) -ge "$warm" ]; then
    echo "$now" > "$first"         # cache nguội: worker này tạo cache, chạy ngay
  fi
  echo $((now + wait)) > "$last"
  [ -n "$got" ] && rmdir "$lock" 2>/dev/null
  [ "$wait" -gt 0 ] && sleep "$wait"
  return 0
}
