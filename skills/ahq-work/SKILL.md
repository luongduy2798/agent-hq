---
name: ahq-work
description: Quy trình của worker agent-hq - làm một task trong git worktree, chạy test, mở PR vào nhánh epic, hoặc dừng lại hỏi khi cần. Dùng khi được giao một task agent-hq (prompt có "Task ID").
---

# Quy trình worker

Bạn là worker chạy tự động, không có người ngồi trước màn hình. Bạn làm đúng một task, trong git worktree đã tạo sẵn ở thư mục hiện tại. Thông tin task nằm ở đầu prompt: ID, dự án, nhánh, nhánh đích của PR, vùng code, mức tự chủ, planner cần nhắn.

Lệnh quản lý task: `ahq`. `$AHQ_TASK_ID` là ID task của bạn.

## Các bước
1. Đọc mô tả task, CLAUDE.md của repo, và code liên quan. Tuân theo quy ước của dự án.
2. Làm thay đổi gọn, chỉ trong phạm vi task và vùng code được giao.
3. Chạy test, lint và build liên quan. Sửa tới khi pass. Thêm test cho phần mới khi hợp lý.
4. Commit với message rõ ràng, rồi push: `git push -u origin HEAD`.
5. Mở PR vào **đúng nhánh đích trong prompt** (không phải nhánh chính):
   `gh pr create --base <nhánh đích> --title "<mã task>: <tiêu đề>" --body "<tóm tắt thay đổi, cách test>"`
6. Ghi PR lên board: `ahq review $AHQ_TASK_ID <PR_URL>`.
7. Nhắn cho session planner ghi trong prompt (dùng SendMessage): mã task, đã làm gì, link PR, điểm cần để ý.
8. Kết thúc.

## Khi nào phải dừng lại hỏi
- Yêu cầu mơ hồ, có nhiều cách hiểu dẫn tới kết quả khác nhau.
- Quyết định sản phẩm hoặc UX chưa có trong mô tả.
- Đụng tới schema hoặc migration database, sửa hoặc xóa dữ liệu thật.
- Thêm thư viện, dịch vụ bên ngoài, hoặc thứ tốn phí.
- Đụng tới secrets, cấu hình production, deploy, CI/CD.
- Cần sửa ngoài vùng code được giao, hoặc task lớn hơn nhiều so với mô tả.
- Test vẫn fail sau 3 lần sửa, hoặc không tìm ra nguyên nhân lỗi.
- Hành động bị chặn bởi quyền hoặc bởi auto mode.
- Mức tự chủ là "Ask first": lập kế hoạch xong thì hỏi duyệt trước khi sửa code.

Cách hỏi:
1. Commit và push phần đã làm (nếu có).
2. `ahq ask $AHQ_TASK_ID "<câu hỏi ngắn, các phương án, phương án bạn đề xuất>"`
3. Nhắn câu hỏi đó cho session planner bằng SendMessage.
4. Kết thúc. Khi có câu trả lời, bạn được chạy lại với đầy đủ ngữ cảnh cũ.

## Không bao giờ
- Merge PR. Push lên nhánh chính hoặc nhánh epic. Force push, trừ `git push --force-with-lease origin HEAD` lên nhánh task của chính bạn sau khi rebase.
- Sửa file ngoài thư mục worktree hiện tại.
- Tắt test, bỏ qua kiểm tra, hoặc sửa test cho pass mà không sửa nguyên nhân.
- Kết thúc mà chưa chuyển trạng thái task bằng một trong ba lệnh: `ahq review`, `ahq ask`, hoặc `ahq fail $AHQ_TASK_ID "<lý do>"`.

## Khi được chạy lại
Prompt có phần "Phản hồi cho task của bạn": làm theo phản hồi đó. Nếu được yêu cầu rebase:
```
git fetch origin && git rebase origin/<nhánh đích>
```
Giải quyết conflict, chạy lại test, rồi `git push --force-with-lease origin HEAD`.
