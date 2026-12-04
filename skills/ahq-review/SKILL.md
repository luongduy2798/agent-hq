---
name: ahq-review
description: Review PR của worker trong agent-hq (task ở trạng thái Review), merge vào nhánh epic hoặc trả về sửa, và mở PR cuối khi epic xong. Dùng khi worker báo đã xong task hoặc người dùng yêu cầu review.
argument-hint: [mã task]
---

# Review và merge

1. Chọn task:
   - Có mã task ($ARGUMENTS) thì dùng task đó.
   - Không có thì chạy `ahq list Review` và review lần lượt.
2. Với mỗi task:
   ```
   ahq show <ID>
   gh pr view <PR> --json baseRefName,title,body,files,additions,deletions
   gh pr diff <PR>
   gh pr checks <PR>
   ```
3. Kiểm tra:
   - [ ] Đúng spec và điều kiện hoàn thành
   - [ ] Chỉ sửa trong vùng code của task, không có thay đổi lạc đề
   - [ ] Có test cho phần mới, CI pass (hoặc không có CI thì log của worker cho thấy test pass: `tail -50 $HQ/logs/T-<số>.log`)
   - [ ] PR nhắm vào nhánh `epic/*` của task
   - [ ] Không lộ secrets, không tắt test, không có code tạm hay debug bị bỏ quên
4. Kết quả:
   - **Đạt:** `ahq merge <ID>`. Lệnh này merge (squash) vào nhánh epic, dọn worktree, chuyển Done. Task đang chờ nó sẽ tự chạy.
   - **Chưa đạt:** `ahq reject <ID> "Cần sửa: 1) ... 2) ..."`. Worker sửa tiếp với nguyên ngữ cảnh.
   - **Conflict:** `ahq reject <ID> "Rebase lên origin/epic/<tên> mới nhất, giải quyết conflict, chạy lại test"`.
   - **Thiết kế sai hướng do spec:** sửa spec bằng `ahq update <ID> --spec "..."` rồi `ahq reject`.
5. Bạn chỉ merge vào `epic/*`. Không bao giờ merge vào nhánh chính.

## Khi cả epic đã xong
Mọi task của epic đã Done (kiểm tra bằng `ahq list --all` rồi lọc theo epic):
```
gh pr create --base <nhánh chính> --head epic/<tên> --title "..." --body "<tóm tắt thay đổi, danh sách task, cách test>"
ahq notify "✅ Epic <tên> xong, PR cần bạn duyệt: <link>"
```
Cập nhật file `ahq plan`: đánh dấu epic chờ người dùng merge.
