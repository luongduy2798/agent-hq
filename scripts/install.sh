#!/bin/sh
# Cài hoặc cập nhật Agent HQ trên macOS và Linux:
#   curl -fsSL https://github.com/luongduy2798/agent-hq/releases/latest/download/install.sh | sh
# Chỉ thay app. Cấu hình, dự án, kế hoạch và dữ liệu board nằm ở ~/.agent-hq, không bị đụng tới.
set -eu

REPOSITORY="${AGENT_HQ_REPOSITORY:-luongduy2798/agent-hq}"
VERSION="${AGENT_HQ_VERSION:-}"
OS="$(uname -s)"
MACHINE="$(uname -m)"
fail() { echo "Chưa cài được: $*" >&2; exit 1; }
get() { curl -fsSL --retry 3 --connect-timeout 15 "$@"; }

printf '%s\n' "$REPOSITORY" | grep -Eq '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' || fail "tên repo không hợp lệ: $REPOSITORY"
case "$MACHINE" in
  arm64|aarch64) ARCH="arm64" ;;
  x86_64|amd64) ARCH="x64" ;;
  *) fail "chưa hỗ trợ máy $MACHINE" ;;
esac
case "$OS" in
  Darwin) PLATFORM="mac"; EXTENSION="zip" ;;
  Linux) PLATFORM="linux"; EXTENSION="AppImage"; [ "$ARCH" = x64 ] || fail "bản Linux mới chỉ có cho máy x86_64"; ARCH="x86_64" ;; # electron-builder đặt tên AppImage theo kiểu này
  *) fail "trên Windows dùng install.ps1" ;;
esac

BASE="${AGENT_HQ_BASE_URL:-https://github.com/$REPOSITORY/releases}"
if [ -z "$VERSION" ]; then
  # Trang latest chuyển hướng tới .../tag/v<phiên bản>: không cần gọi API GitHub (API giới hạn 60 lượt mỗi giờ)
  LATEST="$(curl -fsSLI --retry 3 --connect-timeout 15 --max-time 60 -o /dev/null -w '%{url_effective}' "$BASE/latest")" \
    || fail "không hỏi được bản mới nhất, kiểm tra mạng"
  VERSION="$(printf '%s' "$LATEST" | sed -n 's#.*/tag/v\{0,1\}##p')"
fi
VERSION="${VERSION#v}"
[ -n "$VERSION" ] || fail "chưa có bản phát hành nào"
case "$VERSION" in *[!A-Za-z0-9._-]*) fail "phiên bản không hợp lệ: $VERSION" ;; esac

ASSET="agent-hq-$VERSION-$PLATFORM-$ARCH.$EXTENSION"
TEMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/agent-hq.XXXXXX")"
trap 'rm -rf "$TEMP_DIR"' EXIT HUP INT TERM

echo "Tải Agent HQ $VERSION"
get --max-time 900 "$BASE/download/v$VERSION/$ASSET" -o "$TEMP_DIR/$ASSET" || fail "không tải được $ASSET"
get --max-time 60 "$BASE/download/v$VERSION/checksums.txt" -o "$TEMP_DIR/checksums.txt" || fail "không tải được checksums.txt"
EXPECTED="$(awk -v asset="$ASSET" '$2 == asset { print $1 }' "$TEMP_DIR/checksums.txt")"
if [ "$OS" = Darwin ]; then ACTUAL="$(shasum -a 256 "$TEMP_DIR/$ASSET" | awk '{print $1}')"; else ACTUAL="$(sha256sum "$TEMP_DIR/$ASSET" | awk '{print $1}')"; fi
[ -n "$EXPECTED" ] || fail "checksums.txt không có $ASSET"
[ "$ACTUAL" = "$EXPECTED" ] || fail "file tải về không khớp mã SHA-256, bản đang dùng vẫn giữ nguyên"

# quit_app APP [CHỜ_THÊM]: đóng app đang mở (nếu có) và chờ nó thoát hẳn. Planner, worker chạy riêng nên không dừng.
quit_app() {
  PIDS="$(pgrep -u "$(id -u)" -f "$1" || true)"
  [ -n "$PIDS" ] || return 0
  echo "Đóng Agent HQ đang mở"
  # shellcheck disable=SC2086
  kill $PIDS 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do pgrep -u "$(id -u)" -f "${2:-$1}" >/dev/null 2>&1 || return 0; sleep 1; done
  fail "Agent HQ chưa thoát, hãy tự thoát app rồi chạy lại lệnh cài"
}

if [ "$OS" = Darwin ]; then
  mkdir "$TEMP_DIR/stage"
  ditto -x -k "$TEMP_DIR/$ASSET" "$TEMP_DIR/stage" || fail "gói cài bị hỏng"
  SOURCE="$TEMP_DIR/stage/Agent HQ.app"
  [ -x "$SOURCE/Contents/MacOS/Agent HQ" ] || fail "gói cài thiếu file"
  INSTALL_DIR="${AGENT_HQ_APPLICATIONS_DIR:-/Applications}"
  [ -w "$INSTALL_DIR" ] || { INSTALL_DIR="$HOME/Applications"; mkdir -p "$INSTALL_DIR"; }
  TARGET="$INSTALL_DIR/Agent HQ.app"
  # "$" ở cuối: chỉ app, không phải board trên máy (cùng chương trình nhưng có tham số)
  quit_app "$TARGET/Contents/MacOS/Agent HQ\$"
  # Chép cạnh chỗ cài rồi đổi tên, để lỗi giữa chừng không làm mất bản đang dùng
  NEXT="$INSTALL_DIR/.agent-hq-next.$$.app"; OLD="$INSTALL_DIR/.agent-hq-old.$$.app"
  trap 'rm -rf "$TEMP_DIR" "$NEXT"; [ -e "$TARGET" ] || { [ -e "$OLD" ] && mv "$OLD" "$TARGET"; }; rm -rf "$OLD"' EXIT HUP INT TERM
  ditto "$SOURCE" "$NEXT" || fail "không ghi được vào $INSTALL_DIR"
  if [ -e "$TARGET" ]; then mv "$TARGET" "$OLD"; fi
  mv "$NEXT" "$TARGET" || fail "không ghi được vào $INSTALL_DIR"
  echo "Đã cài $TARGET"
  [ -n "${AGENT_HQ_NO_OPEN:-}" ] || open "$TARGET"
  exit 0
fi

LIB_DIR="${AGENT_HQ_LIB_DIR:-$HOME/.local/lib/agent-hq}"
BIN_DIR="${AGENT_HQ_BIN_DIR:-$HOME/.local/bin}"
SHARE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}"
TARGET="$LIB_DIR/agent-hq.AppImage"
chmod 0755 "$TEMP_DIR/$ASSET"
mkdir "$TEMP_DIR/image"
(cd "$TEMP_DIR/image" && "$TEMP_DIR/$ASSET" --appimage-extract >/dev/null) || fail "gói cài bị hỏng"
ICON="$TEMP_DIR/image/squashfs-root/.DirIcon"
mkdir -p "$LIB_DIR" "$BIN_DIR" "$SHARE_DIR/applications" "$SHARE_DIR/icons/hicolor/512x512/apps"
# App chạy từ thư mục tạm của AppImage. Chờ cả file AppImage thoát, vì nó dọn thư mục tạm sau khi app đóng
APP_RE='/agent-hq-app( --no-sandbox)?$'
quit_app "$APP_RE" "$APP_RE|^$TARGET"
install -m 0755 "$TEMP_DIR/$ASSET" "$TARGET.next"
mv -f "$TARGET.next" "$TARGET"
cat > "$BIN_DIR/agent-hq" <<EOF
#!/bin/sh
# Máy không có FUSE: bung ra thư mục tạm rồi chạy
if [ ! -r /dev/fuse ] || ! { command -v fusermount3 || command -v fusermount; } >/dev/null 2>&1; then export APPIMAGE_EXTRACT_AND_RUN=1; fi
exec "$TARGET" "\$@"
EOF
chmod 0755 "$BIN_DIR/agent-hq"
[ ! -f "$ICON" ] || install -m 0644 "$ICON" "$SHARE_DIR/icons/hicolor/512x512/apps/agent-hq.png"
cat > "$SHARE_DIR/applications/agent-hq.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Agent HQ
Comment=Planner, worker và board cho Claude Code
Exec="$BIN_DIR/agent-hq"
Icon=agent-hq
Terminal=false
Categories=Development;
StartupWMClass=agent-hq-app
EOF
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$SHARE_DIR/applications" >/dev/null 2>&1 || true
echo "Đã cài $TARGET"
[ -n "${AGENT_HQ_NO_OPEN:-}" ] || nohup "$BIN_DIR/agent-hq" >/dev/null 2>&1 &
