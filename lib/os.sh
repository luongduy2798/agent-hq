#!/bin/bash
# Mọi chỗ macOS và Linux (kể cả WSL trên Windows) làm khác nhau: tác vụ nền, giữ máy thức, ngày giờ, sửa file.
# lib/common.sh nạp file này. Tương thích bash 3.2.
case "$(uname -s)" in Darwin) AHQ_OS=mac ;; *) AHQ_OS=linux ;; esac

# AHQ_NS (state/env.sh): chạy thêm một bản agent-hq tách hẳn trên cùng máy, ví dụ để thử. Bình thường để trống.
AHQ_LABEL="com.agenthq${AHQ_NS:+-$AHQ_NS}"
AHQ_UNIT="agenthq${AHQ_NS:+-$AHQ_NS}"

# ---------- Tác vụ nền: launchd trên macOS, systemd --user trên Linux ----------
# svc_install TÊN [--every GIÂY] [--keep] [--log FILE] -- LỆNH...   tạo và nạp; nội dung không đổi mà đang nạp thì để
#   yên (nạp lại sẽ giết tmux server đang giữ planner). --every: chạy định kỳ. --keep: luôn chạy, chết thì mở lại.
#   Không có cả hai: chạy một lần khi đăng nhập.
# svc_loaded, svc_running, svc_start, svc_restart, svc_remove TÊN;  svc_file TÊN: đường dẫn file khai báo
# svc_dir TÊN: thư mục agent-hq mà tác vụ đang trỏ tới
if [ "$AHQ_OS" = mac ]; then
  _gui() { printf 'gui/%s' "$(id -u)"; }
  _xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
  svc_file() { printf '%s' "$HOME/Library/LaunchAgents/$AHQ_LABEL.$1.plist"; }
  svc_loaded() { launchctl print "$(_gui)/$AHQ_LABEL.$1" >/dev/null 2>&1; }
  svc_running() { launchctl print "$(_gui)/$AHQ_LABEL.$1" 2>/dev/null | grep -q 'state = running'; }
  svc_start() {
    if svc_loaded "$1"; then launchctl kickstart "$(_gui)/$AHQ_LABEL.$1" >/dev/null 2>&1
    else launchctl bootstrap "$(_gui)" "$(svc_file "$1")" 2>/dev/null; fi
  }
  svc_restart() { if svc_loaded "$1"; then launchctl kickstart -k "$(_gui)/$AHQ_LABEL.$1" >/dev/null 2>&1; else svc_start "$1"; fi; }
  svc_unload() { launchctl bootout "$(_gui)/$AHQ_LABEL.$1" 2>/dev/null; }
  svc_remove() { svc_unload "$1"; rm -f "$(svc_file "$1")"; }
  _svc_write() {   # TÊN EVERY KEEP LOG LỆNH...
    local name="$1" every="$2" keep="$3" out="$4" a; shift 4
    echo '<?xml version="1.0" encoding="UTF-8"?>'
    echo '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">'
    echo '<plist version="1.0"><dict>'
    echo "  <key>Label</key><string>$AHQ_LABEL.$name</string>"
    printf '  <key>ProgramArguments</key><array>'
    for a in "$@"; do printf '<string>%s</string>' "$(_xml "$a")"; done
    echo '</array>'
    [ -n "$every" ] && echo "  <key>StartInterval</key><integer>$every</integer>"
    echo '  <key>RunAtLoad</key><true/>'
    if [ -n "$keep" ]; then echo '  <key>KeepAlive</key><true/>'; else echo '  <key>AbandonProcessGroup</key><true/>'; fi
    echo '  <key>EnvironmentVariables</key><dict><key>LANG</key><string>en_US.UTF-8</string></dict>'
    echo "  <key>StandardOutPath</key><string>$(_xml "$out")</string>"
    echo "  <key>StandardErrorPath</key><string>$(_xml "$out")</string>"
    echo '</dict></plist>'
  }
  _svc_load() {
    # bootout trả về trước khi tác vụ cũ thoát hẳn: nạp ngay có thể bị từ chối, thử lại vài lần
    local i; svc_unload "$1"
    for i in 1 2 3 4 5 6 7 8 9 10; do
      launchctl bootstrap "$(_gui)" "$(svc_file "$1")" 2>/dev/null && return 0
      svc_loaded "$1" && return 0; sleep 0.5
    done
    return 1
  }
else
  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  _unit() { if [ -f "$HOME/.config/systemd/user/$AHQ_UNIT-$1.timer" ]; then printf '%s.timer' "$AHQ_UNIT-$1"; else printf '%s.service' "$AHQ_UNIT-$1"; fi; }
  _quote() { printf '"%s"' "$(printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/%/%%/g' -e 's/\$/$$/g')"; }
  svc_file() { printf '%s' "$HOME/.config/systemd/user/$AHQ_UNIT-$1.service"; }
  svc_loaded() { systemctl --user -q is-enabled "$(_unit "$1")" 2>/dev/null; }
  svc_running() { systemctl --user -q is-active "$AHQ_UNIT-$1.service" 2>/dev/null; }
  svc_start() { systemctl --user start "$AHQ_UNIT-$1.service" 2>/dev/null; }
  svc_restart() { systemctl --user restart "$AHQ_UNIT-$1.service" 2>/dev/null; }
  svc_unload() { systemctl --user disable --now "$(_unit "$1")" "$AHQ_UNIT-$1.service" >/dev/null 2>&1; }
  svc_remove() { svc_unload "$1"; rm -f "$HOME/.config/systemd/user/$AHQ_UNIT-$1."{service,timer}; systemctl --user daemon-reload 2>/dev/null; systemctl --user reset-failed "$AHQ_UNIT-$1.service" 2>/dev/null; }
  _svc_write() {
    local name="$1" every="$2" keep="$3" out="$4" a; shift 4
    printf '[Unit]\nDescription=Agent HQ: %s\n\n[Service]\nEnvironment=LANG=C.UTF-8\nExecStart=' "$name"
    for a in "$@"; do _quote "$a"; printf ' '; done
    # KillMode=process: planner, worker do lượt dispatcher mở vẫn sống khi lượt đó kết thúc
    printf '\nStandardOutput=append:%s\nStandardError=append:%s\nKillMode=process\n' "$out" "$out"
    if [ -n "$keep" ]; then printf 'Restart=always\nRestartSec=3\n'; else printf 'Type=oneshot\nTimeoutStartSec=infinity\n'; fi
    [ -n "$every" ] || printf '\n[Install]\nWantedBy=default.target\n'
  }
  _svc_load() {
    local timer="$HOME/.config/systemd/user/$AHQ_UNIT-$1.timer"
    rm -f "$timer"
    [ -n "$2" ] && printf '[Unit]\nDescription=Agent HQ: %s\n\n[Timer]\nOnActiveSec=1\nOnUnitActiveSec=%s\nAccuracySec=1\n\n[Install]\nWantedBy=timers.target\n' "$1" "$2" > "$timer"
    loginctl enable-linger "$(id -un)" >/dev/null 2>&1   # chạy cả khi chưa đăng nhập màn hình
    systemctl --user daemon-reload && systemctl --user enable "$(_unit "$1")" >/dev/null 2>&1 \
      && systemctl --user restart --no-block "$(_unit "$1")"
  }
fi
svc_install() {
  local name="$1" every="" keep="" out="" file new; shift
  out="$HQ/logs/launchd-$name.log"
  while [ $# -gt 0 ]; do
    case "$1" in
      --every) every="$2"; shift 2 ;; --keep) keep=1; shift ;; --log) out="$2"; shift 2 ;; --) shift; break ;; *) return 1 ;;
    esac
  done
  file=$(svc_file "$name"); mkdir -p "$(dirname "$file")" || return 1
  new=$(_svc_write "$name" "$every" "$keep" "$out" "$@")
  [ -f "$file" ] && [ "$(cat "$file")" = "$new" ] && svc_loaded "$name" && return 0
  printf '%s\n' "$new" > "$file"
  _svc_load "$name" "$every"
}
svc_dir() { sed -nE 's#.*[">]([^">]+)/(dispatcher|start)\.sh.*#\1#p' "$(svc_file "$1")" 2>/dev/null | head -n1; }

# ---------- Lệnh khác nhau ----------
# keep_awake: chạy mãi, giữ máy không ngủ khi tắt màn hình
if [ "$AHQ_OS" = mac ]; then
  AHQ_KEEP_AWAKE="caffeinate -is"
  date_of() { date -r "$1" "$2"; }                                         # EPOCH +ĐỊNH_DẠNG
  epoch_of() { LC_ALL=C date -j -f "%Y-%m-%d %H:%M:%S" "$1" +%s 2>/dev/null; }   # "2026-12-29 17:00:00"
  sha1_of() { shasum "$1" | cut -d' ' -f1; }
  sed_i() { sed -i '' "$@"; }
  new_uuid() { uuidgen | tr 'A-Z' 'a-z'; }
else
  AHQ_KEEP_AWAKE="systemd-inhibit --what=idle:sleep --who=agent-hq --why=worker sleep infinity || sleep infinity"
  date_of() { date -d "@$1" "$2"; }
  epoch_of() { LC_ALL=C date -d "$1" +%s 2>/dev/null; }
  sha1_of() { sha1sum "$1" | cut -d' ' -f1; }
  sed_i() { sed -i "$@"; }
  new_uuid() { cat /proc/sys/kernel/random/uuid; }
fi
