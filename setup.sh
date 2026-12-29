#!/bin/bash
# Cài hoặc cập nhật phần chạy của agent-hq: kiểm tra công cụ, cấu hình, quyền, skill, tác vụ nền. App gọi file này; chạy
# tay cũng được, chạy lại an toàn (ví dụ sau khi thêm dự án hoặc sửa skill).
# setup.sh refresh: chỉ làm mới quyền, skill và tác vụ nền sau khi app thay file code, không mở hay dừng planner, worker.
HQ="$(cd "$(dirname "$0")" && pwd)"
cd "$HQ" || exit 1
MODE="$1"

ok()   { echo "  ✓ $*"; }
warn() { echo "  ⚠ $*"; }
err()  { echo "  ✗ $*"; exit 1; }

echo "1) Công cụ"
miss=""
for c in claude tmux gh jq git curl python3; do
  command -v "$c" >/dev/null 2>&1 && ok "$c" || miss="$miss $c"
done
[ -z "$miss" ] || err "Thiếu:$miss. Mở app Agent HQ, mục Cài đặt, Công cụ để cài."
[ "$MODE" = refresh ] || { gh auth status >/dev/null 2>&1 && ok "gh đã đăng nhập" || err "Chưa đăng nhập GitHub. Chạy: gh auth login"; }

echo "2) Cấu hình"
[ -f config.env ]    || { cp config.example.env config.env; chmod 600 config.env; echo "  Đã tạo config.env"; }
[ -f projects.conf ] || { cp projects.example.conf projects.conf; echo "  Đã tạo projects.conf"; }
mkdir -p state logs worktrees plans

P=""
for c in claude tmux gh jq git python3; do
  d=$(dirname "$(command -v "$c")"); case ":$P:" in *":$d:"*) ;; *) P="$P:$d" ;; esac
done
{ echo "export PATH=\"${P#:}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin\""
  [ -n "$AHQ_NS" ] && echo "export AHQ_NS=\"$AHQ_NS\""; } > state/env.sh.new && mv state/env.sh.new state/env.sh

source lib/common.sh
other=$(svc_dir dispatcher)
if [ -n "$other" ] && [ "$other" != "$HQ" ] && [ -f "$other/dispatcher.sh" ]; then
  err "Máy đang chạy một bản agent-hq khác ở $other. Gỡ bản đó trước: $other/uninstall.sh"
fi

if [ "$MODE" != refresh ]; then
  n=0
  for p in $(project_names); do
    load_project "$p"
    git -C "$REPO_DIR" rev-parse --git-dir >/dev/null 2>&1 || err "[$p] không phải git repo: $REPO_DIR (sửa projects.conf)"
    git -C "$REPO_DIR" remote get-url origin >/dev/null 2>&1 || err "[$p] repo chưa có remote origin"
    if [ "$AHQ_OS" = mac ]; then case "$REPO_DIR" in
      "$HOME/Documents"*|"$HOME/Desktop"*|"$HOME/Downloads"*)
        warn "[$p] repo nằm trong Documents/Desktop/Downloads: tiến trình nền có thể bị macOS chặn, nên chuyển ra ~/Projects" ;;
    esac; fi
    ok "[$p] $REPO_DIR (nhánh $BASE_BRANCH)"; n=$((n+1))
  done
  [ "$n" -gt 0 ] || warn "Chưa có dự án nào: thêm trong app, mục Cài đặt, Dự án"

  [ -n "$AHQ_URL" ] && [ -n "$AHQ_TOKEN" ] || err "Chưa nối board: chọn board trong app, mục Cài đặt, Board"
  curl -fsS --max-time 15 "${AHQ_URL%/}/healthz" >/dev/null || err "Không kết nối được board: ${AHQ_URL%/}/healthz"
  synced=$("$HQ/bin/ahq" sync-projects) || err "Board từ chối AHQ_TOKEN hoặc lỗi API (xem thông báo phía trên)"
  ok "Board $AHQ_URL${synced:+ (dự án: $synced)}"
  if [ -n "$TELEGRAM_BOT_TOKEN" ] && [ -n "$TELEGRAM_CHAT_ID" ]; then ok "Telegram"; else echo "  Chưa cài Telegram: việc cần bạn thì planner nhắn trong khung chat"; fi
fi

echo "3) Quyền và skill"
sed "s#__HQ__#$HQ#g" templates/worker-settings.json  > state/worker-settings.json
# Settings của planner do planner-loop.sh tạo mỗi lần mở (state/planner-settings-<tên>.json, kèm thư mục được đọc)
chmod +x ./*.sh bin/ahq
ok "settings cho planner và worker"
mkdir -p "$HOME/.claude/skills"
for d in skills/*/; do
  s=$(basename "$d")
  rm -rf "$HOME/.claude/skills/$s"
  cp -R "$d" "$HOME/.claude/skills/$s"
done
ok "Skill: $(ls skills | tr '\n' ' ')-> ~/.claude/skills"

echo "4) Tác vụ nền"
install_services() {
  svc_install dispatcher --every "${DISPATCH_INTERVAL:-120}" -- /bin/bash "$HQ/dispatcher.sh" schedule || err "Không tạo được tác vụ dispatcher"
  svc_install start -- /bin/bash -c "sleep 20; \"$HQ/start.sh\" login" || err "Không tạo được tác vụ tự chạy khi đăng nhập"
}
if [ "$MODE" = refresh ]; then
  # Chưa cài tác vụ nào thì để app cài ở bước đầu, không tự bật
  [ -f "$(svc_file dispatcher)" ] && install_services
  echo; echo "Xong."; exit 0
fi
"$HQ/start.sh" >/dev/null
install_services
ok "dispatcher mỗi ${DISPATCH_INTERVAL:-120}s, tự chạy khi đăng nhập"

echo
echo "Xong. Planner và worker xem trong app, hoặc:"
echo "  tmux -L $AHQ_TMUX_P attach -t planner     (Ctrl+B rồi số để chuyển cửa sổ, Ctrl+B rồi D để thoát xem)"
echo "  Muốn gõ lệnh ahq trong terminal: export PATH=\"$HQ/bin:\$PATH\""
