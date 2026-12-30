---
name: ahq-review
description: Kiểm tra kết quả một epic của agent-hq (các task Done đã được ghép vào nhánh epic trên máy), trả task về sửa nếu cần, và tạo PR epic vào nhánh chính khi người dùng yêu cầu. Dùng khi người dùng muốn xem kết quả epic, review trước khi tạo PR, hoặc bảo tạo PR.
argument-hint: [tên epic]
---

# Kiểm tra epic và tạo PR

Task xong (Done) đã được hệ thống tự ghép (squash, mỗi task một commit) vào nhánh `epic/<tên>` trên máy. Không có PR cho từng task. Người dùng kiểm tra cả epic rồi mới tạo một PR vào nhánh chính.

1. Chọn epic:
   - Có tên ($ARGUMENTS) thì dùng epic đó.
   - Không có thì chạy `ahq epics` và hỏi người dùng epic nào (ưu tiên epic có `open` = 0).
   - Planner nhóm (`$AHQ_GROUP`): epic cùng tên ở các repo là các mục riêng (trường `project`). Review từng repo; mọi lệnh `ahq pr`, `ahq try` bên dưới thêm `--project <dự án>`.
2. Xem kết quả. Worktree tích hợp của epic là trường `worktree` trong `ahq epics` (thư mục `worktrees/epic/<dự án>/<tên>` của agent-hq; epic cũ có thể ở `worktrees/epic-<tên>`):
   ```
   git -C <worktree> log --oneline <nhánh chính>..HEAD     # mỗi task một commit "<mã task>: tên"
   git -C <worktree> diff --stat <nhánh chính>...HEAD
   git -C <worktree> diff <nhánh chính>...HEAD
   ```
   Chạy test của dự án trong worktree đó nếu có lệnh test, trừ khi `ahq checks` là `fast` (đang phát triển): khi đó chỉ xem log và diff, người dùng bảo chạy test thì mới chạy.
3. Kiểm tra:
   - [ ] Đủ các task của epic, đúng spec
   - [ ] Không có thay đổi lạc đề, code tạm hay debug bị bỏ quên, secrets
   - [ ] Task có dòng `Cần nhìn hình`: xem ảnh worker để ở `state/shots/<mã task>/` của agent-hq, so với ảnh mẫu
   - [ ] Test pass trên nhánh epic (chế độ `full`, hoặc khi người dùng bảo)
4. Báo người dùng ngắn gọn: epic đã làm gì, điểm cần họ tự xem, kết quả test.
5. Nếu có task cần sửa: `ahq reject <ID> "Cần sửa: 1) ... 2) ..."`. Worker sửa tiếp trên nhánh task, rồi được ghép lại vào epic (thành thêm một commit). Không sửa tay trong worktree epic, dù chỉ vài dòng: planner không viết code.
6. **Chỉ khi người dùng bảo tạo PR:** `ahq pr <tên>`. Lệnh này push `epic/<tên>` và tạo PR vào nhánh chính (đã có PR thì chỉ đẩy cập nhật). Gửi link PR cho người dùng. Bạn không tự merge PR vào nhánh chính. Chỉ khi người dùng bảo merge thì chạy `ahq epic-merge <tên>` (merge khi hết task mở, không conflict, check CI qua). Khi `AUTO_MERGE=1` hệ thống tự làm việc này sau `ahq pr`.

Cập nhật file `ahq plan`: trạng thái epic (dev xong / đã tạo PR / đã merge).

Người dùng muốn chạy thử ở thư mục repo quen thuộc (có sẵn .env, node_modules, extension đã load): `ahq try <tên> --project <dự án>` đưa repo chính sang code mới nhất của epic (detached HEAD, repo phải không có thay đổi chưa commit). Chạy lại để cập nhật khi có task mới ghép vào. Xong thì `ahq try --back --project <dự án>`. Chỉ chạy khi người dùng yêu cầu. Epic đang được thử thì không được dọn.

Sau khi PR đã merge, hệ thống tự dọn epic (`ahq cleanup`): ngay khi `ahq epics` thấy PR vừa chuyển sang đã merge, chậm nhất trong vòng 30 phút: xóa worktree, nhánh epic và nhánh task, rồi ghi dòng tổng kết vào mục "Epic đã xong" của file kế hoạch. Người dùng muốn dọn ngay thì chạy `ahq cleanup <tên>`. Task trên board và commit trong nhánh chính vẫn còn, nên vẫn tra cứu được.

Luồng PR của epic chỉ có một: epic dev xong thì hệ thống tự tạo PR của chính epic (`ahq pr`). PR chưa merge được (conflict, check CI lỗi, hook chặn push) thì người dùng bấm **Kiểm tra** rồi **Sửa** ở tab Epic: hệ thống tạo một task sửa ngay trong epic, xong thì PR tự cập nhật. Người dùng nhờ qua chat thì chạy `ahq epic-check <epic> --project <dự án>` (xem nguyên nhân) và `ahq epic-fix <epic> --project <dự án>` (tạo task sửa). Planner KHÔNG tự tạo task để làm PR, giải conflict hay squash epic sang nhánh khác, và không bao giờ tạo task ngoài epic cho việc của epic.

