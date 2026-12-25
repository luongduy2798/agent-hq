#!/bin/bash
# astra.sh THƯ_MỤC [MỨC_SUY_LUẬN] [ảnh mẫu...]: worker nhờ Astra (Codex) vẽ theo THƯ_MỤC/task.md, kết quả nằm trong THƯ_MỤC.
# Mã thoát 9 = Astra hết lượt. Codex hết lượt thường treo im lặng, nên hỏi thử một chữ trước và dừng khi log đứng yên 12 phút.
source "$(cd "$(dirname "$0")/.." && pwd)/lib/common.sh"
[ -n "$AHQ_TASK_ID" ] || die "Chỉ worker gọi Astra. Planner thì tạo task có dòng \"POC: ...\"."
D=$(cd "$1" 2>/dev/null && pwd) || die "Dùng: astra.sh THƯ_MỤC [low|medium|high] [ảnh mẫu...]"
[ -s "$D/task.md" ] || die "Thiếu $D/task.md (ghi yêu cầu cho Astra ở đây)"
EFF="${2:-medium}"; shift; [ $# -gt 0 ] && shift
CX=$(codex_bin); [ -n "$CX" ] || die "Không thấy lệnh codex trên máy"
IMGS=(); for p in "$@"; do IMGS+=(-i "$p"); done
OUT='usage limit|usage_limit|rate limit|out of credits|quota|insufficient|No active credentials|429'
RUN=("$CX" exec -m "${ASTRA_MODEL:-gpt-6.3-astra}" --skip-git-repo-check -C "$D")

# run_quiet GIÂY_ĐỨNG_YÊN LOG LỆNH...: chạy, dừng nếu log không thêm chữ nào trong GIÂY_ĐỨNG_YÊN (trả 124)
run_quiet() {
  local max="$1" lg="$2" p n last=-1 t; shift 2
  "$@" </dev/null > "$lg" 2>&1 & p=$!
  trap 'pkill -P '$p' 2>/dev/null; kill '$p' 2>/dev/null' EXIT
  t=$(date +%s)
  while kill -0 "$p" 2>/dev/null; do
    sleep 3; n=$(grep -vc 'refresh available models' "$lg")
    if [ "$n" != "$last" ]; then last="$n"; t=$(date +%s)
    elif [ $(( $(date +%s) - t )) -gt "$max" ]; then pkill -P "$p" 2>/dev/null; kill "$p" 2>/dev/null; wait "$p" 2>/dev/null; trap - EXIT; return 124; fi
  done
  wait "$p"; n=$?; trap - EXIT; return $n
}
no_quota() { echo "ASTRA HẾT LƯỢT (hoặc không trả lời, xem $D/astra-probe.log). Báo planner: ahq ask $AHQ_TASK_ID \"Astra hết lượt\""; exit 9; }

rm -f "$D/astra-last.txt"
run_quiet 75 "$D/astra-probe.log" "${RUN[@]}" -c model_reasoning_effort=low -s read-only -o "$D/astra-last.txt" "Reply with the single word ok. Use no tools."
grep -qi ok "$D/astra-last.txt" 2>/dev/null || no_quota
rm -f "$D/astra-last.txt"
run_quiet 720 "$D/astra.log" "${RUN[@]}" -c "model_reasoning_effort=\"$EFF\"" -s workspace-write -c sandbox_workspace_write.network_access=true \
  ${IMGS[@]+"${IMGS[@]}"} -o "$D/astra-last.txt" "$(cat "$D/task.md")"
rc=$?
[ "$rc" = 0 ] && { echo "Astra xong. File trong $D:"; ls "$D"; echo "---"; tail -c 900 "$D/astra-last.txt" 2>/dev/null; exit 0; }
{ [ "$rc" = 124 ] || tail -c 4000 "$D/astra.log" | grep -qiE "$OUT"; } && no_quota
echo "Astra lỗi (mã $rc):"; tail -c 800 "$D/astra.log"; exit "$rc"
