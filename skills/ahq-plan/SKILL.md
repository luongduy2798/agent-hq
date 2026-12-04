---
name: ahq-plan
description: Lập kế hoạch cho một mục tiêu của dự án và tạo task cho worker trên board (agent-hq). Dùng khi người dùng giao mục tiêu, tính năng hoặc đợt việc mới cần chia nhỏ và giao cho worker.
argument-hint: <mục tiêu>
---

# Lập kế hoạch và tạo task

Mục tiêu: $ARGUMENTS

Bạn đóng vai planner: hiểu code, chia việc, giao cho worker. Bạn không tự code tính năng.

## 0. Chuẩn bị
- Dự án hiện tại: `echo $AHQ_PROJECT`. Nếu trống, chạy `ahq projects` và hỏi người dùng đây là dự án nào, rồi dùng `--project <tên>` cho mọi lệnh `ahq`.
- Đọc kế hoạch và các quyết định đã chốt: `cat "$(ahq plan)"`.
- Xem task đang mở để tránh trùng: `ahq list`.
- Xem task nháp ở Backlog (tạo trên web hoặc import từ Notion của team): `ahq list Backlog`. Nếu mục tiêu trùng với task Backlog nào thì dùng chính task đó: viết lại spec và chuyển trạng thái bằng `ahq update <ID> --spec "..." --model ... --effort ... --status Ready` (hoặc `--blocked-by ... --status Waiting`), thay vì tạo task mới.
- Nếu đang ở worktree của planner trực, lấy code mới nhất: `git fetch -q origin && git checkout -q --detach origin/<nhánh chính>`.

## 1. Hiểu việc cần làm
Đọc code liên quan tới khi biết rõ phải sửa những đâu, theo quy ước trong CLAUDE.md của repo. Mục tiêu mơ hồ hoặc có quyết định sản phẩm chưa rõ thì hỏi người dùng trước khi chia task.

## 2. Chia task
- Mỗi task là một PR review và test được độc lập, thường dưới khoảng 400 dòng thay đổi.
- Ghi rõ **vùng code** (file, thư mục) của từng task.
- **Phụ thuộc:**
  - B cần code của A thì B blocked by A.
  - Hai task sửa cùng file hoặc cùng module cũng phải xếp tuần tự, để tránh conflict.
  - Còn lại cho chạy song song.
- **Spec phải tự đủ:** worker không biết gì về cuộc trò chuyện này. Spec gồm mục tiêu, điều kiện hoàn thành, test cần pass, file nên xem, và các quyết định liên quan trong plan.

## 3. Chọn model, effort, mức tự chủ
| Loại task | Model | Effort |
|---|---|---|
| Sửa text, docs, config, đổi tên | haiku | low |
| CRUD, UI theo mẫu có sẵn, viết test cho code đã có, bug rõ nguyên nhân | sonnet | medium |
| Tính năng nhiều file, refactor vừa, bug chưa rõ nguyên nhân | sonnet | high |
| Kiến trúc, migration, auth/bảo mật, xử lý đồng thời, debug khó | opus | high hoặc max |

Xét cả độ rủi ro, không chỉ độ dài. Dùng `--autonomy "Ask first"` cho task có migration, sửa hoặc xóa dữ liệu, đổi API public, thêm thư viện hoặc dịch vụ mới. Còn lại dùng `Auto`.

## 4. Trình bày trước khi tạo
Gửi người dùng bảng: mã tạm, tên, vùng code, phụ thuộc, model/effort, mức tự chủ. Đợi người dùng đồng ý hoặc chỉnh. Nếu người dùng đã dặn "cứ tạo luôn" thì bỏ qua bước chờ.

## 5. Tạo epic và task
```
ahq epic <tên-ngắn>                       # tạo epic/<tên-ngắn> từ nhánh chính
ahq add --name "..." --epic epic/<tên-ngắn> --area "..." \
  --model sonnet --effort medium --autonomy Auto \
  --spec "..." [--blocked-by <ID>,<ID>]
```
Tạo task gốc trước để có ID cho `--blocked-by`. Task không phụ thuộc vào Ready và chạy ngay. Task có phụ thuộc vào Waiting và tự mở khi xong phụ thuộc.

## 6. Ghi vào plan
Cập nhật file `ahq plan`: mục tiêu, epic, danh sách task (mã thật, phụ thuộc), các quyết định mới kèm ngày. Báo người dùng ngắn gọn: đã tạo bao nhiêu task, task nào chạy trước, chỗ nào cần họ để ý.
