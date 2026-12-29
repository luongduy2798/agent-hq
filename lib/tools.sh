#!/bin/bash
# Công cụ và tài khoản mà agent-hq cần. App gọi khi cài lần đầu, chạy tay cũng được.
# Dùng: tools.sh check         mỗi dòng: tên|1 hoặc 0|chi tiết  (không cần jq, chưa cài gì vẫn chạy)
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
missing() { local c; for c in git python3 curl tmux jq gh claude; do has "$c" || printf '%s ' "$c"; done; }

check() {
  local c who
  for c in git python3 curl tmux jq gh claude; do
    if has "$c"; then echo "$c|1|$(command -v "$c")"; else echo "$c|0|"; fi
  done
  if has claude && has python3; then
    who=$(claude auth status 2>/dev/null | python3 -c 'import json,sys
try: d = json.load(sys.stdin)
except ValueError: d = {}
print(d.get("email") or "đã đăng nhập" if d.get("loggedIn") else "")' 2>/dev/null)
  fi
  if [ -n "$who" ]; then echo "login-claude|1|$who"; else echo "login-claude|0|"; fi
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

case "$1" in
  check) check ;;
  install)
    if [ "$AHQ_OS" = mac ]; then install_mac; else install_linux; fi || { echo; echo "Chưa cài xong, xem lỗi ở trên."; exit 1; }
    if ! has claude; then
      echo "Cài Claude Code"
      curl -fsSL https://claude.ai/install.sh | bash || { echo; echo "Chưa cài được Claude Code."; exit 1; }
    fi
    left=$(missing)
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
  *) sed -n '2,6p' "$0" | sed 's/^# //'; exit 1 ;;
esac
