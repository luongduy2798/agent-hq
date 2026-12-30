#!/bin/sh
# Dựng board Agent HQ trên server Linux có Docker:
#   curl -fsSL https://github.com/luongduy2798/agent-hq/releases/latest/download/install-board.sh | sh
# Chạy lại lệnh này để cập nhật: giữ nguyên dữ liệu, mật khẩu và mã kết nối.
set -eu

REPOSITORY="${AGENT_HQ_REPOSITORY:-luongduy2798/agent-hq}"
BASE="${AGENT_HQ_BASE_URL:-https://github.com/$REPOSITORY/releases}"
DIR="${AGENT_HQ_BOARD_DIR:-$HOME/agent-hq-board-server}"
IMAGE="node:24.16-bookworm-slim"
fail() { echo "Chưa dựng được board: $*" >&2; exit 1; }
[ -r /dev/tty ] || [ -n "${AGENT_HQ_BOARD_DOMAIN:-}" ] || fail "cần chạy trong một cửa sổ lệnh để trả lời vài câu hỏi"
ask() { printf '%s' "$1" > /dev/tty; IFS= read -r REPLY < /dev/tty; }
ask_hidden() { printf '%s' "$1" > /dev/tty; stty -echo < /dev/tty; IFS= read -r REPLY < /dev/tty || true; stty echo < /dev/tty; echo > /dev/tty; }

command -v docker >/dev/null 2>&1 || fail "server chưa có Docker. Cài theo https://docs.docker.com/engine/install rồi chạy lại"
docker info >/dev/null 2>&1 || fail "không dùng được Docker. Thêm tài khoản vào nhóm docker (sudo usermod -aG docker \$USER, rồi đăng nhập lại)"
docker compose version >/dev/null 2>&1 || fail "thiếu Docker Compose v2"

VERSION="${AGENT_HQ_VERSION:-}"
[ -n "$VERSION" ] || VERSION="$(curl -fsSLI --retry 3 --connect-timeout 15 -o /dev/null -w '%{url_effective}' "$BASE/latest" | sed -n 's#.*/tag/v\{0,1\}##p')"
VERSION="${VERSION#v}"
case "$VERSION" in ''|*[!A-Za-z0-9._-]*) fail "không hỏi được bản mới nhất" ;; esac
ASSET="agent-hq-board-$VERSION.tar.gz"
TEMP_DIR="$(mktemp -d)"
trap 'stty echo < /dev/tty 2>/dev/null || true; rm -rf "$TEMP_DIR"' EXIT HUP INT TERM
echo "Tải board $VERSION"
curl -fsSL --retry 3 "$BASE/download/v$VERSION/$ASSET" -o "$TEMP_DIR/$ASSET" || fail "không tải được $ASSET"
curl -fsSL --retry 3 "$BASE/download/v$VERSION/checksums.txt" -o "$TEMP_DIR/checksums.txt" || fail "không tải được checksums.txt"
(cd "$TEMP_DIR" && awk -v a="$ASSET" '$2 == a' checksums.txt > one.txt && [ -s one.txt ] && sha256sum -c one.txt >/dev/null) || fail "file tải về không khớp mã SHA-256"

mkdir -p "$DIR"; cd "$DIR"
mkdir "$TEMP_DIR/app"; tar -xzf "$TEMP_DIR/$ASSET" -C "$TEMP_DIR/app"
[ -f "$TEMP_DIR/app/server.mjs" ] || fail "gói board thiếu file"

if [ ! -s .env ]; then
  # Board dựng cách khác (vd từ mã nguồn) dùng chung tên và dữ liệu: dựng tiếp ở đây sẽ đè lên board đang chạy
  OTHER="$(docker ps -a --filter label=com.docker.compose.project=agent-hq-board --format '{{.Label "com.docker.compose.project.working_dir"}}' | grep -vxF -e "$(pwd)" -e "$(pwd -P)" | head -n 1)"
  [ -z "$OTHER" ] || fail "server đã có board ở $OTHER, không cần chạy lệnh này. Trong app chọn \"Nhập địa chỉ và mã API riêng\", mã là dòng API_TOKEN trong $OTHER/.env"
  DOMAIN="${AGENT_HQ_BOARD_DOMAIN:-}"
  if [ -z "$DOMAIN" ]; then ask "Địa chỉ mở board, thường là một subdomain, ví dụ board.tenmien.com: "; DOMAIN="$REPLY"; fi
  DOMAIN="$(printf '%s' "$DOMAIN" | sed -e 's#^https\{0,1\}://##' -e 's#/.*##')"
  printf '%s\n' "$DOMAIN" | grep -Eq '^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' || fail "địa chỉ không hợp lệ: $DOMAIN"
  HTTPS="${AGENT_HQ_BOARD_HTTPS:-}"
  if [ -z "$HTTPS" ]; then
    # Cổng 80, 443 đã có web khác dùng: board chạy sau proxy có sẵn, không hỏi
    if docker ps --format '{{.Ports}}' | grep -Eq ':(80|443)->' || { command -v ss >/dev/null 2>&1 && ss -ltn | grep -Eq ':(80|443)[[:space:]]'; }; then
      HTTPS=no; echo "Server đã có web ở cổng 80, 443: board sẽ chạy sau Nginx hay proxy đang có"
    else
      ask "Tự cài HTTPS cho board? Dùng Cloudflare Tunnel hay proxy khác thì chọn n. [Y/n] "; case "$REPLY" in n|N) HTTPS=no ;; *) HTTPS=yes ;; esac
    fi
  fi
  PASSWORD="${AGENT_HQ_BOARD_PASSWORD:-}"
  while [ -z "$PASSWORD" ]; do
    ask_hidden "Đặt mật khẩu mở board trên web (ít nhất 8 ký tự): "; PASSWORD="$REPLY"
    [ "${#PASSWORD}" -ge 8 ] || { echo "Mật khẩu quá ngắn" > /dev/tty; PASSWORD=""; continue; }
    ask_hidden "Nhập lại mật khẩu: "; [ "$REPLY" = "$PASSWORD" ] || { echo "Hai lần nhập khác nhau" > /dev/tty; PASSWORD=""; }
  done
  # Mật khẩu đi qua stdin, không nằm trong tham số lệnh; file .env chỉ lưu mã băm
  mkdir "$TEMP_DIR/env"; chmod 777 "$TEMP_DIR/env"
  printf '%s\n%s\n' "$PASSWORD" "$PASSWORD" | docker run --rm -i -v "$TEMP_DIR/app:/app:ro" -v "$TEMP_DIR/env:/work" -w /work \
    -e "APP_ORIGIN=https://$DOMAIN" "$IMAGE" sh -c 'node /app/setup.mjs >/dev/null && cat .env && rm -f .env' > "$TEMP_DIR/dotenv" || fail "không tạo được cấu hình"
  umask 077
  { grep -v -e '^DB_PATH=' -e '^TRUSTED_PROXY_IP=' "$TEMP_DIR/dotenv"
    [ "$HTTPS" = yes ] && echo "TRUSTED_PROXY_HOST=caddy"; echo "BOARD_HTTPS=$HTTPS"; } > .env
  umask 022
fi
grep -q '^API_TOKEN=.' .env || fail "$DIR/.env thiếu API_TOKEN"
ORIGIN="$(sed -n 's/^APP_ORIGIN=//p' .env)"; DOMAIN="${ORIGIN#https://}"
HTTPS="$(sed -n 's/^BOARD_HTTPS=//p' .env)"

rm -rf app.next; mv "$TEMP_DIR/app" app.next; chmod -R a+rX app.next
{
  cat <<EOF
# install-board.sh tạo file này, mỗi lần chạy lại sẽ ghi đè. Muốn thêm gì thì viết vào compose.override.yaml.
name: agent-hq-board
services:
  agent-hq-board:
    image: $IMAGE
    user: node
    working_dir: /app
    command: ["node", "server.mjs"]
    env_file: .env
    environment:
      NODE_ENV: production
      PORT: 8790
      DB_PATH: /data/agent-hq-board.sqlite
    volumes:
      - ./app:/app:ro
      - agent-hq-board-data:/data
    restart: unless-stopped
    logging: { driver: json-file, options: { max-size: "10m", max-file: "3" } }
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:8790/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 10s
EOF
  if [ "$HTTPS" = yes ]; then cat <<EOF
  caddy:
    image: caddy:2-alpine
    ports: ["80:80", "443:443"]
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
    restart: unless-stopped
    depends_on: [agent-hq-board]
EOF
  else cat <<EOF
    ports: ["127.0.0.1:8790:8790"]
EOF
  fi
  echo "volumes:"; echo "  agent-hq-board-data:"; [ "$HTTPS" = yes ] && echo "  caddy-data:" || true
} > compose.yaml
[ "$HTTPS" != yes ] || printf '%s {\n\treverse_proxy agent-hq-board:8790 {\n\t\theader_up X-Real-IP {remote_host}\n\t}\n}\n' "$DOMAIN" > Caddyfile

# Thư mục dữ liệu phải thuộc người dùng "node" trong container
docker run --rm -v agent-hq-board_agent-hq-board-data:/data "$IMAGE" chown node:node /data
# Giữ một bản sao dữ liệu trước khi cập nhật
if [ -d app ]; then
  docker compose stop agent-hq-board >/dev/null 2>&1 || true
  docker run --rm -v agent-hq-board_agent-hq-board-data:/data "$IMAGE" sh -c 'mkdir -p /data/truoc-cap-nhat && cp -a /data/*.sqlite* /data/truoc-cap-nhat/ 2>/dev/null || true'
  rm -rf app.old; mv app app.old
fi
mv app.next app
if ! docker compose up -d --force-recreate --wait --wait-timeout 90 agent-hq-board; then
  docker compose logs --tail 20 agent-hq-board >&2 || true
  if [ -d app.old ]; then rm -rf app; mv app.old app; docker compose up -d --force-recreate agent-hq-board || true; fail "bản mới không chạy, đã quay lại bản cũ"; fi
  fail "board không chạy, xem lỗi ở trên"
fi
rm -rf app.old
[ "$HTTPS" != yes ] || docker compose up -d caddy || fail "không mở được cổng 80, 443: server đang có web khác dùng. Xóa $DIR/.env, chạy lại và chọn n ở câu HTTPS"

TOKEN="$(sed -n 's/^API_TOKEN=//p' .env)"
CODE="ahq1.$(printf '%s\n%s' "$ORIGIN" "$TOKEN" | base64 | tr -d '\n=' | tr '+/' '-_')"
echo
echo "Board đang chạy: $ORIGIN"
if [ "$HTTPS" != yes ]; then
  echo "Còn một bước: trong Nginx, Nginx Proxy Manager hay Cloudflare Tunnel, trỏ $DOMAIN (HTTPS) về http://127.0.0.1:8790"
  echo "Proxy chạy trong Docker thì không vào được địa chỉ đó: nối board vào mạng của proxy rồi trỏ về http://agent-hq-board:8790."
  echo "Cách nối: https://github.com/$REPOSITORY/blob/main/board/README.md#board-sau-proxy"
fi
echo
echo "Mã kết nối, dán vào app Agent HQ (giữ kín như mật khẩu):"
echo
echo "$CODE"
echo
