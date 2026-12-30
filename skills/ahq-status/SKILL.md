---
name: ahq-status
description: Báo cáo tình hình hệ thống agent-hq của dự án - task đang chạy, đang chờ, lỗi, câu hỏi tồn đọng, chi phí - và xử lý task lỗi hoặc kẹt. Dùng khi người dùng hỏi tình hình, tiến độ, hoặc "có gì cần tôi không".
---

# Tình hình

1. Thu thập:
   ```
   ahq list                       # task đang mở của dự án (planner nhóm: của mọi dự án trong nhóm)
   tmux -L ahq-workers list-windows -t workers  # worker đang chạy (cửa sổ mang mã task)
   cat "$(ahq plan)"              # epic đang chạy
   ahq epics                      # tiến độ từng epic
   ```
2. Báo người dùng thật ngắn (họ thường đọc trên điện thoại), theo thứ tự:
   1. **Cần bạn quyết định:** câu hỏi đã escalate, epic đã dev xong chờ bạn kiểm tra và tạo PR (`ahq epics`, epic có `open` = 0).
   2. **Đang chạy:** mã task và tên.
   3. **Lỗi hoặc kẹt:** task Failed, task In progress mà không có cửa sổ worker.
   4. **Tiến độ epic:** số task Done / tổng.
3. Xử lý những việc tự xử lý được:
   - **Failed:** đọc `$HQ/logs/<mã task>.log` và `.err`. Lỗi môi trường thì `ahq status <ID> Ready`. Spec chưa rõ thì `ahq update <ID> --spec "..."` rồi Ready. Quá khó thì `ahq answer <ID> "..." --model opus --effort high`.
   - **In progress mà không có worker** (ví dụ sau khi khởi động lại máy): có session_id thì `ahq status <ID> Resume`, không có thì `ahq status <ID> Ready`.
   - **Needs approval chưa xử lý:** dùng skill ahq-answer.
   - **Worker treo** (log đứng im) hoặc làm lan man: `ahq restart <ID> "chốt phần nào, bỏ phần nào"`.
   - **Review** quá vài phút (worker đã báo xong nhưng chưa được ghép, ví dụ máy tắt giữa chừng): `ahq merge <ID>`.
   - **Epic đã merge mà vẫn còn worktree/nhánh:** `ahq cleanup <tên> --dry-run` để xem lý do bỏ qua (còn task mở, PR chưa merge, còn thay đổi chưa vào nhánh chính). Thường hệ thống tự dọn trong 30 phút.
4. Khi người dùng hỏi về chi phí hoặc hiệu quả: xem các trường cost_usd, turns, attempts (`ahq show <ID>`, hoặc mở task trên web). Đề xuất chỉnh bảng chọn model trong skill ahq-plan nếu thấy:
   - một loại task hay phải nâng model, hoặc
   - model nhẹ vẫn làm tốt một loại task đang dùng model nặng.
