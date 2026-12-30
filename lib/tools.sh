#!/bin/bash
# Công cụ và tài khoản mà agent-hq cần. App gọi khi cài lần đầu, chạy tay cũng được.
# Dùng: tools.sh check         mỗi dòng: tên|1 hoặc 0|chi tiết  (không cần jq, chưa cài gì vẫn chạy)
#                             riêng login-claude có thêm cột thứ tư: hạn đăng nhập (ISO, giờ UTC), không rõ thì trống
#       tools.sh install       cài thứ còn thiếu (có thể hỏi mật khẩu máy để cài)
#       tools.sh login-claude | login-github
HQ="$(cd "$(dirname "$0")/.." && pwd)"
source "$HQ/lib/os.sh"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/home/linuxbrew/.linuxbrew/bin:$HOME/.local/bin"

# macOS chưa có Command Line Tools thì git, python3 ở /usr/bin chỉ là vỏ: gọi vào là hiện hộp thoại cài
has() {
  local p; p=$(command -v "$1") || return 1
  [ "$AHQ_OS" = mac ] && [ "$p" = "/usr/bin/$1" ] && case "$1" in git|python3) xcode-select -p >/dev/null 2>&1 ;; *) true ;; esac && return 0
  [ "$AHQ_OS" = mac ] && [ "$p" = "/usr/bin/$1" ] && return 1
  return 0
}
wsl() { grep -qi microsoft /proc/version 2>/dev/null; }
# Linux: tác vụ nền chạy bằng systemd. Ubuntu cũ trong WSL chưa bật sẵn
no_systemd() { [ "$AHQ_OS" = linux ] && [ ! -d /run/systemd/system ]; }
missing() { local c; for c in git python3 curl tmux jq gh claude; do has "$c" || printf '%s ' "$c"; done; }

check() {
  local c who until=""
  for c in git python3 curl tmux jq gh claude; do
    if has "$c"; then echo "$c|1|$(command -v "$c")"; else echo "$c|0|"; fi
  done
  if [ "$AHQ_OS" = linux ]; then if no_systemd; then echo "systemd|0|"; else echo "systemd|1|đang chạy"; fi; fi
  if has claude && has python3; then
    who=$(claude auth status 2>/dev/null | python3 -c 'import json,sys
try: d = json.load(sys.stdin)
except ValueError: d = {}
print((d.get("email") or "đã đăng nhập") + "|" + (d.get("loginExpiresAt") or "") if d.get("loggedIn") else "")' 2>/dev/null)
    until="${who##*|}"; who="${who%|*}"
  fi
  # state/claude-logout: worker vừa chạy thì Claude báo mất đăng nhập, dù auth status vẫn ghi là đang đăng nhập
  if [ -n "$who" ] && [ "$(cat "$HQ/state/claude-logout" 2>/dev/null)" = "1|$until" ]; then echo "login-claude|0|$who, đã hết hạn"
  elif [ -n "$who" ]; then echo "login-claude|1|$who|$until"; else echo "login-claude|0|"; fi
  who=""
  has gh && who=$(gh auth status 2>&1 | sed -nE 's/.*Logged in to github.com (account|as) ([^ ]+).*/\2/p' | head -n1)
  if [ -n "$who" ] && has git && [ -n "$(git config --global user.email)" ]; then echo "login-github|1|$who"
  elif [ -n "$who" ]; then echo "login-github|0|$who, git chưa có tên và email để ghi commit"
  else echo "login-github|0|"; fi
}

install_mac() {
  local m pk="" c
  m=$(missing)
  if ! command -v brew >/dev/null; then
    case " $m" in *" git "*|*" python3 "*|*" tmux "*|*" jq "*|*" gh "*)
      echo "Cài Homebrew (nơi lấy tmux, jq, gh). Máy sẽ hỏi mật khẩu đăng nhập của bạn."
      /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" || return 1
      eval "$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv)" ;;
    esac
  fi
  for c in tmux jq gh git python3; do case " $m" in *" $c "*) has "$c" || pk="$pk $c" ;; esac; done
  [ -z "$pk" ] || brew install $pk || return 1
}
install_linux() {
  local m sudo=""; m=$(missing); [ "$(id -u)" = 0 ] || sudo=sudo
  case " $m" in *" git "*|*" python3 "*|*" curl "*|*" tmux "*|*" jq "*|*" gh "*) ;; *) return 0 ;; esac
  echo "Cài:$m. Máy sẽ hỏi mật khẩu của bạn."
  if command -v apt-get >/dev/null; then
    $sudo apt-get update && $sudo apt-get install -y git python3 curl tmux jq ca-certificates || return 1
    if ! has gh; then
      # Kho chính thức của GitHub CLI: bản có sẵn trong Ubuntu quá cũ
      $sudo mkdir -p -m 755 /etc/apt/keyrings
      curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | $sudo tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null || return 1
      $sudo chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
      echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
        | $sudo tee /etc/apt/sources.list.d/github-cli.list >/dev/null
      $sudo apt-get update && $sudo apt-get install -y gh || return 1
    fi
  elif command -v dnf >/dev/null; then $sudo dnf install -y git python3 curl tmux jq gh
  elif command -v pacman >/dev/null; then $sudo pacman -Sy --needed --noconfirm git python curl tmux jq github-cli
  else echo "Không rõ cách cài trên bản Linux này. Tự cài:$m"; return 1; fi
}

# Bật systemd trong WSL rồi khởi động lại bản Linux đó
enable_systemd() {
  local sudo=""; [ "$(id -u)" = 0 ] || sudo=sudo
  wsl || { echo "Máy này không chạy systemd, Agent HQ cần systemd để chạy planner và worker ở nền."; return 1; }
  echo "Bật systemd trong WSL. Máy sẽ hỏi mật khẩu Linux của bạn."
  [ -x /usr/lib/systemd/systemd ] || $sudo apt-get install -y systemd systemd-sysv || return 1
  if ! grep -qE '^ *systemd *= *true' /etc/wsl.conf 2>/dev/null; then
    if grep -q '^\[boot\]' /etc/wsl.conf 2>/dev/null; then $sudo sed -i -e '/^ *systemd *=/d' -e 's/^\[boot\].*/[boot]\nsystemd=true/' /etc/wsl.conf
    else printf '[boot]\nsystemd=true\n' | $sudo tee -a /etc/wsl.conf >/dev/null; fi || return 1
  fi
  echo; printf 'Bấm Enter để khởi động lại %s trong WSL (cửa sổ %s đang mở sẽ đóng, việc dở trong đó sẽ mất): ' "$WSL_DISTRO_NAME" "$WSL_DISTRO_NAME"
  read -r _
  /mnt/c/Windows/System32/wsl.exe --terminate "$WSL_DISTRO_NAME"
}

case "$1" in
  check) check ;;
  install)
    if [ "$AHQ_OS" = mac ]; then install_mac; else install_linux; fi || { echo; echo "Chưa cài xong, xem lỗi ở trên."; exit 1; }
    if ! has claude; then
      echo "Cài Claude Code"
      curl -fsSL https://claude.ai/install.sh | bash || { echo; echo "Chưa cài được Claude Code."; exit 1; }
    fi
    left=$(missing)
    if [ -z "$left" ] && no_systemd; then enable_systemd; exit; fi
    [ -z "$left" ] && { echo; echo "Đã đủ công cụ."; exit 0; }
    echo; echo "Còn thiếu: $left"; exit 1 ;;
  login-claude) exec claude auth login ;;
  login-github)
    gh auth status >/dev/null 2>&1 || gh auth login --hostname github.com --git-protocol https --web || exit 1
    # Để worker commit và đẩy code được: dùng tài khoản gh cho git, thêm tên và email nếu máy chưa có
    gh auth setup-git
    if [ -z "$(git config --global user.email)" ]; then
      git config --global user.email "$(gh api user --jq '"\(.id)+\(.login)@users.noreply.github.com"')"
      [ -n "$(git config --global user.name)" ] || git config --global user.name "$(gh api user --jq '.name // .login')"
    fi
    echo; echo "GitHub: xong." ;;
  *) sed -n '2,7p' "$0" | sed 's/^# //'; exit 1 ;;
esac
