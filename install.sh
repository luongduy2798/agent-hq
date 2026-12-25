#!/bin/bash
# Cài/cập nhật agent-hq trên macOS. Chạy lại an toàn (ví dụ sau khi thêm dự án hoặc sửa skill).
HQ="$(cd "$(dirname "$0")" && pwd)"
cd "$HQ" || exit 1

ok()  { echo "  ✓ $*"; }
err() { echo "  ✗ $*"; exit 1; }

echo "1) Công cụ"
miss=""
for c in claude tmux gh jq git curl uuidgen; do
  command -v "$c" >/dev/null 2>&1 && ok "$c" || miss="$miss $c"
done
[ -z "$miss" ] || err "Thiếu:$miss  -> brew install tmux gh jq (claude: https://code.claude.com)"
gh auth status >/dev/null 2>&1 && ok "gh đã đăng nhập" || err "Chạy: gh auth login"

echo "2) Cấu hình"
[ -f config.env ]    || { cp config.example.env config.env; echo "  Đã tạo config.env"; }
[ -f projects.conf ] || { cp projects.example.conf projects.conf; echo "  Đã tạo projects.conf"; }
mkdir -p state logs worktrees plans

P=""
for c in claude tmux gh jq git; do P="$P:$(dirname "$(command -v "$c")")"; done
echo "export PATH=\"${P#:}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin\"" > state/env.sh

source lib/common.sh
n=0
for p in $(project_names); do
  load_project "$p"
  git -C "$REPO_DIR" rev-parse --git-dir >/dev/null 2>&1 || err "[$p] không phải git repo: $REPO_DIR (sửa projects.conf)"
  git -C "$REPO_DIR" remote get-url origin >/dev/null 2>&1 || err "[$p] repo chưa có remote origin"
  case "$REPO_DIR" in
    "$HOME/Documents"*|"$HOME/Desktop"*|"$HOME/Downloads"*)
      echo "  ⚠ [$p] repo nằm trong Documents/Desktop/Downloads: tiến trình nền có thể bị macOS chặn, nên chuyển ra ~/Projects" ;;
  esac
  ok "[$p] $REPO_DIR (nhánh $BASE_BRANCH)"; n=$((n+1))
done
[ "$n" -gt 0 ] || err "projects.conf chưa có dự án nào. Sửa file rồi chạy lại."

[ -n "$AHQ_URL" ] || err "Điền AHQ_URL trong config.env rồi chạy lại"
[ -n "$AHQ_TOKEN" ] || err "Điền AHQ_TOKEN (API_TOKEN của board) trong config.env rồi chạy lại"
curl -fsS --max-time 15 "${AHQ_URL%/}/healthz" >/dev/null || err "Không kết nối được board: ${AHQ_URL%/}/healthz"
synced=$("$HQ/bin/ahq" sync-projects) || err "Board từ chối AHQ_TOKEN hoặc lỗi API (xem thông báo phía trên)"
ok "Board $AHQ_URL (dự án: $synced)"
if [ -n "$TELEGRAM_BOT_TOKEN" ] && [ -n "$TELEGRAM_CHAT_ID" ]; then ok "Telegram"; else echo "  ⚠ Chưa cấu hình Telegram: planner vẫn nhận mọi sự kiện, việc cần bạn thì planner nhắn trong khung chat"; fi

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

echo "4) launchd"
LA="$HOME/Library/LaunchAgents"; mkdir -p "$LA"; U=$(id -u)
cat > "$LA/com.agenthq.dispatcher.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.agenthq.dispatcher</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$HQ/dispatcher.sh</string><string>schedule</string></array>
  <key>StartInterval</key><integer>${DISPATCH_INTERVAL:-120}</integer>
  <key>RunAtLoad</key><true/>
  <key>AbandonProcessGroup</key><true/>
  <key>StandardOutPath</key><string>$HQ/logs/launchd-dispatcher.log</string>
  <key>StandardErrorPath</key><string>$HQ/logs/launchd-dispatcher.log</string>
</dict></plist>
EOF
cat > "$LA/com.agenthq.start.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.agenthq.start</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>-c</string><string>sleep 20; "$HQ/start.sh" login</string></array>
  <key>RunAtLoad</key><true/>
  <key>AbandonProcessGroup</key><true/>
  <key>StandardOutPath</key><string>$HQ/logs/launchd-start.log</string>
  <key>StandardErrorPath</key><string>$HQ/logs/launchd-start.log</string>
</dict></plist>
EOF
for x in dispatcher start; do launchctl bootout "gui/$U" "$LA/com.agenthq.$x.plist" 2>/dev/null; done
"$HQ/start.sh" >/dev/null
for x in dispatcher start; do launchctl bootstrap "gui/$U" "$LA/com.agenthq.$x.plist" || err "launchctl bootstrap $x"; done
ok "dispatcher mỗi ${DISPATCH_INTERVAL:-120}s, tự chạy khi đăng nhập"

echo
echo "Xong. Tiếp theo:"
echo "  tmux -L ahq-planner attach -t planner     (mỗi dự án hoặc nhóm dự án một cửa sổ; Ctrl+B rồi số để chuyển; Ctrl+B rồi D để thoát xem)"
echo "  Lần đầu mở planner trong thư mục agent-hq: chấp nhận tin tưởng thư mục nếu được hỏi."
echo "  Thêm vào ~/.zshrc:  export PATH=\"$HQ/bin:\$PATH\""
