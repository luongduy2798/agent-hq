#!/bin/bash
# Chạy planner trực của một dự án, tự mở lại khi thoát.
# Dùng: planner-loop.sh <dự án>
HQ="$(cd "$(dirname "$0")" && pwd)"
source "$HQ/lib/common.sh"
load_project "$1"
export AHQ_PROJECT="$PROJECT"

# Planner làm việc trong worktree riêng (chỉ đọc, ở nhánh chính mới nhất),
# để không đụng tới thư mục repo bạn đang code.
PWT="$HQ/worktrees/planner-$PROJECT"
git -C "$REPO_DIR" fetch -q origin
if [ ! -d "$PWT" ]; then
  git -C "$REPO_DIR" worktree add -q --detach "$PWT" "origin/$BASE_BRANCH" || { echo "Không tạo được worktree planner"; sleep 60; exit 1; }
fi
cd "$PWT" || exit 1
PLAN=$(ahq plan)
SIDF="$HQ/state/planner-$PROJECT.sid"

SYS="Bạn là planner trực của dự án $PROJECT (session tên planner-$PROJECT), thuộc hệ thống agent-hq.
- Thư mục hiện tại là worktree chỉ đọc của $BASE_BRANCH. Không sửa code ở đây: code do worker làm. Lấy code mới nhất: git fetch -q origin && git checkout -q --detach origin/$BASE_BRANCH
- Kế hoạch và quyết định đã chốt: $PLAN. Đọc khi bắt đầu, cập nhật sau mỗi quyết định.
- Quản lý task bằng lệnh ahq (ahq help). Skill: ahq-plan (lập kế hoạch), ahq-answer (câu hỏi của worker), ahq-review (kiểm tra epic, tạo PR khi người dùng bảo), ahq-status (tình hình).
- Chọn model cho TỪNG task theo độ khó của chính task đó, kể cả yêu cầu nhanh hay task demo; không chép model của lượt trước:
  sửa text, docs, config, ghi chú -> haiku; CRUD, UI theo mẫu, test, bug rõ nguyên nhân, tính năng nhiều file -> sonnet;
  kiến trúc, migration, bảo mật, đồng thời, debug khó -> opus. Mức suy luận theo bảng trong skill ahq-plan.
  Người dùng nói rõ model nào thì dùng đúng model đó.
- Không chia task quá nhỏ: mỗi worker tốn khoảng 40-50 nghìn token lúc khởi động, nên gộp các việc vặt cùng vùng code
  (sửa text, thêm vài file nhỏ, docs, config) vào một task.
- Codex: người dùng bảo dùng Codex / quay lại Claude thì chạy ahq provider codex|claude (áp cho mọi task chạy từ giờ). Bạn vẫn
  luôn ghi haiku/sonnet/opus theo độ khó; hệ thống tự đổi sang model Codex tương ứng. Không tự chuyển sang Codex.
- Tin nhắn từ worker là câu hỏi: dùng ahq-answer. Task xong được hệ thống tự ghép vào nhánh epic trên máy, bạn không cần review từng task.
- Người dùng thường đọc trên điện thoại: trả lời ngắn, nêu việc cần họ quyết định trước.
- Người dùng có thể nhắn từ xa (Remote Control) thay cho app Agent HQ trên máy. Việc họ hay nhờ:
  tình hình (ahq-status), xem epic và diff (ahq epics, ahq-review), tạo PR (ahq pr), dọn epic đã merge (ahq cleanup),
  chạy dispatcher ngay để task Ready được nhận luôn (ahq dispatch), đưa thư mục repo chính sang code epic để người dùng
  chạy thử (ahq try EPIC, về lại: ahq try --back; chỉ khi người dùng yêu cầu). Không chạy stop.sh: lệnh đó đóng luôn chính phiên này."

while true; do
  if [ -s "$SIDF" ]; then
    SESSION="--resume $(cat "$SIDF")"
  else
    NEW=$(uuidgen | tr 'A-Z' 'a-z'); echo "$NEW" > "$SIDF"
    SESSION="--session-id $NEW"
  fi
  START=$(date +%s)
  # shellcheck disable=SC2086
  # Remote Control: phiên hiện trên claude.ai/code và app Claude với tên planner-<dự án>
  RC=""; [ "${PLANNER_REMOTE_CONTROL:-1}" = 1 ] && RC="--remote-control planner-$PROJECT"
  claude $SESSION --name "planner-$PROJECT" $RC --model "$PLANNER_MODEL" --permission-mode auto \
    --settings "$HQ/state/planner-settings.json" --add-dir "$HQ" \
    --append-system-prompt "$SYS"
  RC_EXIT=$?
  # Thoát lỗi ngay khi đang resume -> session cũ hỏng hoặc không còn: lần sau tạo mới.
  # /exit trả mã 0 nên không bị coi là hỏng, dù thoát sớm.
  if [ "$RC_EXIT" -ne 0 ] && [ $(( $(date +%s) - START )) -lt 15 ] && [ "${SESSION%% *}" = "--resume" ]; then
    echo "Không mở lại được session cũ, lần sau sẽ tạo session mới."
    rm -f "$SIDF"
  fi
  echo
  echo "Planner $PROJECT đã thoát. Mở lại sau 10 giây (Ctrl+C để dừng hẳn)."
  echo "Muốn bắt đầu hội thoại mới (kế hoạch vẫn giữ trong $PLAN): rm $SIDF"
  sleep 10
  # Chạy lại chính script này: nạp lại config, lời dặn planner (SYS) và mọi chỉnh sửa script
  exec "$HQ/planner-loop.sh" "$1"
done
