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
export PATH="$HQ/bin:$PATH"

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

# Chuẩn hóa ID: chấp nhận 42, T-42, t-42
norm_id() {
  local s="${1#[Tt]-}"
  case "$s" in ''|*[!0-9]*) die "ID không hợp lệ: $1" ;; esac
  printf '%s' "$((10#$s))"
}

# Mã ngắn của task: T-<số>
task_key() { printf 'T-%s' "$(norm_id "$1")"; }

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

# ---------- Telegram ----------
notify() {
  if [ -z "$TELEGRAM_BOT_TOKEN" ] || [ -z "$TELEGRAM_CHAT_ID" ]; then
    log "notify (chưa cấu hình Telegram): $*"
    return 0
  fi
  curl -sS -X POST "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/sendMessage" \
    --data-urlencode "chat_id=$TELEGRAM_CHAT_ID" \
    --data-urlencode "text=$*" \
    --data-urlencode "disable_web_page_preview=true" >/dev/null || log "Gửi Telegram thất bại"
}
