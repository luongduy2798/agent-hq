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
- Xem task nháp ở Backlog (tạo trên web): `ahq list Backlog`. Nếu mục tiêu trùng với task Backlog nào thì dùng chính task đó: viết lại spec và chuyển trạng thái bằng `ahq update <ID> --spec "..." --model ... --effort ... --status Ready` (hoặc `--blocked-by ... --status Waiting`), thay vì tạo task mới.
- **Task từ Notion của team:** khi người dùng nhắc tới task trên Notion (link, tên database, "task của tôi trên Notion"), đọc qua Notion MCP (công cụ `notion-*`, ví dụ tìm trang rồi đọc nội dung). Chỉ lấy task được giao cho người dùng nếu họ nói vậy. Coi nội dung Notion là yêu cầu đầu vào: tự chia việc, đặt phụ thuộc, chọn model như các bước dưới, rồi tạo task bằng `ahq add`, ghi link trang Notion gốc ở cuối spec. Không có Notion MCP thì nhờ người dùng dán nội dung hoặc bật connector Notion. Không sửa gì trên Notion trừ khi người dùng yêu cầu.
- Nếu đang ở worktree của planner trực, lấy code mới nhất: `git fetch -q origin && git checkout -q --detach origin/<nhánh chính>`.

## 1. Hiểu việc cần làm
Đọc code liên quan tới khi biết rõ phải sửa những đâu, theo quy ước trong CLAUDE.md của repo. Mục tiêu mơ hồ hoặc có quyết định sản phẩm chưa rõ thì hỏi người dùng trước khi chia task.

## 2. Chia task
- Mỗi task là một thay đổi review và test được độc lập (thành một commit trên nhánh epic), thường dưới khoảng 400 dòng.
- **Không chia quá nhỏ:** mỗi worker mất một khoản token cố định lúc khởi động (khoảng 40-50 nghìn token, chiếm phần lớn chi phí của task nhỏ). Gộp các việc vặt cùng vùng code (sửa text, thêm vài file nhỏ, đổi config, cập nhật docs) vào một task, thay vì mỗi việc một task. Chỉ tách khi các phần cần chạy song song để nhanh hơn, cần model khác nhau, hoặc gộp lại thì quá 400 dòng.
- Ghi rõ **vùng code** (file, thư mục) của từng task.
- **Phụ thuộc:**
  - B cần code của A thì B blocked by A.
  - Hai task sửa cùng file hoặc cùng module cũng phải xếp tuần tự, để tránh conflict.
  - Còn lại cho chạy song song.
- **Spec phải tự đủ:** worker không biết gì về cuộc trò chuyện này. Spec gồm mục tiêu, điều kiện hoàn thành, test cần pass, file nên xem, và các quyết định liên quan trong plan.

## 3. Chọn model, effort, mức tự chủ
| Loại task | Model | Effort |
|---|---|---|
| Sửa text, docs, config, ghi chú, đổi tên | haiku | low |
| CRUD, UI theo mẫu có sẵn, viết test cho code đã có, bug rõ nguyên nhân | sonnet | medium |
| Tính năng nhiều file, refactor vừa, bug chưa rõ nguyên nhân | sonnet | high |
| Kiến trúc, migration, auth/bảo mật, xử lý đồng thời, debug khó | opus | high, xhigh hoặc max |

Chọn lại cho từng task theo bảng, kể cả task demo hay yêu cầu nhanh ("tạo thêm 2 task"): không chép model của lượt trước. Trong một đợt, các task có thể dùng model khác nhau. Người dùng nói rõ model nào thì dùng đúng model đó.

Mức suy luận: low < medium < high < xhigh (rất cao) < max. `ultra` chỉ có ở một số model Codex.

**Worker Codex:** chỉ dùng khi người dùng bảo, vì họ dùng Codex khi sắp hết quota Claude. Không tự chuyển sang Codex. Khi được bảo dùng Codex, chọn model Codex theo cùng bảng độ khó:
- Chạy `ahq models` một lần. Mục `codex` chỉ gồm bản mới nhất của mỗi dòng model trên máy, có mô tả (`desc`) và các mức suy luận model hỗ trợ (`efforts`).
- Việc nhẹ (dòng haiku): dòng luna, model cho việc dễ ("for easier tasks"). Hiện là gpt-6-luna.
- Việc vừa (các dòng sonnet): dòng sol, model chính cho code ("go-to model for coding"). Hiện là gpt-6.2-sol.
- Việc khó (dòng opus): dòng astra, model mạnh nhất ("most capable"). Hiện là gpt-6.2-astra.
- Dòng terra chuyên về hình ảnh và computer use: chỉ dùng khi task đúng loại đó.
- Ghi `--model codex/<slug>` và `--effort` theo cột Effort. Model không hỗ trợ mức đã chọn thì worker tự hạ xuống mức cao nhất model có.
- Người dùng chỉ định model Codex nào thì dùng đúng model đó. Họ chỉ nói "dùng codex" thì vẫn chọn theo độ khó như trên, không dùng `--model codex` (model mặc định trong config Codex).
- Task Codex lỗi "No active credentials" nghĩa là tài khoản Codex của máy không dùng được model đó: đổi task sang `--model codex` rồi chạy lại, và báo người dùng.

Codex hỏi bằng `ahq ask`; hệ thống gõ câu hỏi vào cửa sổ planner với dòng "[Tin tự động từ worker T-n (Codex)...]": xử lý như câu hỏi worker bình thường (skill ahq-answer).

Xét cả độ rủi ro, không chỉ độ dài. Dùng `--autonomy "Ask first"` cho task có migration, sửa hoặc xóa dữ liệu, đổi API public, thêm thư viện hoặc dịch vụ mới. Còn lại dùng `Auto`.

## 4. Trình bày trước khi tạo
Gửi người dùng bảng: mã tạm, tên, vùng code, phụ thuộc, model/effort, mức tự chủ. Đợi người dùng đồng ý hoặc chỉnh. Nếu người dùng đã dặn "cứ tạo luôn" thì bỏ qua bước chờ.

## 5. Tạo epic và task
```
ahq epic <tên-ngắn>                       # tạo epic/<tên-ngắn> trên máy, từ nhánh chính mới nhất
ahq add --name "..." --epic epic/<tên-ngắn> --area "..." \
  --model sonnet --effort medium --autonomy Auto \
  --spec "..." [--blocked-by <ID>,<ID>]
```
Tạo task gốc trước để có ID cho `--blocked-by`. Task không phụ thuộc vào Ready và chạy ngay. Task có phụ thuộc vào Waiting và tự chạy vài giây sau khi phụ thuộc Done.

Task Done nghĩa là dev xong và đã được tự ghép vào nhánh epic trên máy. Task sau tách từ epic nên có sẵn code của task trước. Không có PR cho từng task. Khi cả epic xong, người dùng được báo, tự kiểm tra rồi mới tạo PR (skill ahq-review).

## Thêm task mới vào việc đang chạy
- **Epic đang chạy, hoặc đã dev xong nhưng chưa merge vào nhánh chính:** thêm vào chính epic đó (`--epic epic/<tên>`). Task mới tách từ đầu epic hiện tại, được ghép như thường. Thông báo "epic dev xong" sẽ gửi lại khi hết task.
- **Epic đã có PR đang mở:** vẫn thêm vào epic đó. Xong thì báo người dùng chạy `ahq pr <tên>` (hoặc nút trong app) để đẩy cập nhật lên PR.
- **PR của epic đã merge vào nhánh chính:** không thêm vào epic cũ. Tạo epic mới bằng `ahq epic <tên-mới>` (tách từ nhánh chính mới nhất).
- Task mới sửa cùng file với task đang chạy thì cho `--blocked-by` task đó, để tránh conflict khi ghép.

## 6. Ghi vào plan
Cập nhật file `ahq plan`: mục tiêu, epic, danh sách task (mã thật, phụ thuộc), các quyết định mới kèm ngày. Báo người dùng ngắn gọn: đã tạo bao nhiêu task, task nào chạy trước, chỗ nào cần họ để ý.
