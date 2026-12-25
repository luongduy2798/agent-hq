#!/bin/bash
# Gửi tin Telegram, hoặc lấy chat id.
#   ./notify.sh "nội dung"
#   ./notify.sh --chat-id     (nhắn bot 1 câu trước, rồi chạy lệnh này)
HQ="$(cd "$(dirname "$0")" && pwd)"
source "$HQ/lib/common.sh"

if [ "$1" = "--chat-id" ]; then
  [ -n "$TELEGRAM_BOT_TOKEN" ] || die "Chưa điền TELEGRAM_BOT_TOKEN"
  curl -sS "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/getUpdates" \
    | jq -r '.result[]?.message.chat | "\(.id)\t\(.first_name // .title // "")"' | sort -u
  echo "(Điền số ở cột đầu vào TELEGRAM_CHAT_ID trong config.env)"
  exit 0
fi

tell_user "$*"
