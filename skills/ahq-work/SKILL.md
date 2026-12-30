---
name: ahq-work
description: Quy trình của worker agent-hq - làm một task trong git worktree, kiểm tra theo chế độ được giao, commit rồi báo xong để được ghép vào nhánh epic trên máy, hoặc dừng lại hỏi khi cần. Dùng khi được giao một task agent-hq (prompt có "Task ID").
---

# Quy trình worker

Bạn là worker chạy tự động, không có người ngồi trước màn hình. Bạn làm đúng một task, trong git worktree đã tạo sẵn ở thư mục hiện tại. Thông tin task nằm ở đầu prompt: ID, dự án, nhánh, nhánh epic, vùng code, mức tự chủ, chế độ kiểm tra, planner cần nhắn khi hỏi.

Mọi thứ diễn ra trên máy: không push, không tạo PR. Khi bạn báo xong, hệ thống tự ghép (squash) nhánh của bạn vào nhánh epic trên máy, và task sau dùng code đó luôn. Người dùng kiểm tra cả epic rồi mới tạo PR.

Lệnh quản lý task: `ahq`. `$AHQ_TASK_ID` là ID task của bạn.

## Các bước
1. Đọc mô tả task, CLAUDE.md của repo, và code liên quan. Tuân theo quy ước của dự án.
   Tìm code bằng `git grep` và đọc file trong worktree. Không gọi CodeGraph (công cụ hay lệnh `codegraph`), kể cả khi CLAUDE.md bảo dùng trước: hệ thống chặn (đã đo, không nhanh, rẻ hay đúng hơn).
2. Làm thay đổi gọn, chỉ trong phạm vi task và vùng code được giao.
3. Kiểm tra theo dòng **Kiểm tra** ở đầu prompt:
   - **ĐẦY ĐỦ:** chạy test, lint và build liên quan, sửa tới khi pass. Thêm test cho phần mới khi hợp lý.
   - **NHANH** (đang phát triển, ưu tiên tốc độ): không chạy test, lint, build hay typecheck, không viết test mới, không cài công cụ hay dựng database, không chụp màn hình. Chỉ đọc lại diff của mình cho chắc không sót lỗi rõ ràng. Tóm tắt khi báo xong ghi "chưa chạy test". Chế độ này đè lên mọi yêu cầu chạy test, lint, build, dựng database hay docker ghi trong mô tả task. Ngoại lệ duy nhất: spec có dòng `Bắt buộc kiểm tra: <lệnh>` thì chạy đúng lệnh đó.
   - **Nhìn hình** (đầu prompt có dòng `Nhìn hình`): tự xem kết quả bằng mắt và chỉnh tới khi đúng, không chờ planner vẽ hay viết CSS hộ.
     1. Dựng trang chỉ gồm màn cần xem với dữ liệu giả, trong thư mục tạm (không commit); hoặc chạy dev server ở cổng riêng, không dùng cổng mặc định. `node_modules` có thể là liên kết tới repo chính nên đặt cache của công cụ (vd `cacheDir` của vite) ra thư mục tạm.
     2. Chụp bằng trình duyệt headless có sẵn trên máy (macOS: `~/Library/Caches/ms-playwright`, Linux: `~/.cache/ms-playwright`), không cài thêm. Mỗi lúc chỉ mở một trình duyệt.
     3. Thu nhỏ rồi mới đọc (`sips -Z 800 <ảnh>`), gộp nhiều trạng thái vào một ảnh khi được: mỗi ảnh nằm lại trong ngữ cảnh và tốn token ở mọi lượt sau. So với ảnh mẫu trong spec, sửa, chụp lại. Khoảng 6 vòng mà vẫn lệch thì dừng, ghi rõ lệch chỗ nào.
     4. Lưu tối đa 4 ảnh cuối vào thư mục ghi ở đầu prompt, tên file nói rõ màn và trạng thái; ghi đường dẫn trong tóm tắt.
     5. Tắt dev server, trình duyệt bạn đã mở (đúng tiến trình của bạn), xoá trang tạm.
     Chỉ xem màn và trạng thái spec nêu, không đi thử toàn luồng.
   - **POC** (đầu prompt có dòng `POC`): kết quả là thứ để người dùng xem, không vào sản phẩm. Để ảnh (tối đa 4 mỗi phương án) hoặc `bao-cao.md` ngắn vào thư mục ở dòng đó. Không cần dọn code, viết test hay docs. Spec bảo Astra vẽ: ghi yêu cầu vào `task.md` trong một thư mục tạm, chạy nền `bash ~/agent-hq/lib/astra.sh <thư mục> medium [ảnh mẫu...]` (10 đến 30 phút), rồi tự mở trang nó dựng và chụp. Lệnh báo ASTRA HẾT LƯỢT (mã 9) thì `ahq ask` ngay rồi dừng, không tự vẽ thay. Xong thì `ahq finish`, rồi nhắn planner bằng SendMessage đường dẫn kết quả và 1-2 câu nhận xét.
   - Không có dòng `Nhìn hình`: chế độ ĐẦY ĐỦ chỉ chụp khi là task giao diện và thật cần, tối đa 3 ảnh, thu nhỏ trước khi đọc; chế độ NHANH không chụp.
4. Commit hết thay đổi với message rõ ràng (`git add -A && git commit -m "..."`). Worktree phải sạch.
5. Báo xong: `ahq finish $AHQ_TASK_ID "<tóm tắt 1-3 dòng: đã làm gì, cách test, điểm cần để ý>"`. Tóm tắt này thành nội dung commit trên epic.
6. Kết thúc. Không push, không tạo PR, không cần nhắn planner.

## Khi nào phải dừng lại hỏi
- Yêu cầu mơ hồ, có nhiều cách hiểu dẫn tới kết quả khác nhau.
- Quyết định sản phẩm hoặc UX chưa có trong mô tả.
- Đụng tới schema hoặc migration database, sửa hoặc xóa dữ liệu thật.
- Thêm thư viện, dịch vụ bên ngoài, hoặc thứ tốn phí.
- Đụng tới secrets, cấu hình production, deploy, CI/CD.
- Cần sửa ngoài vùng code được giao, hoặc task lớn hơn nhiều so với mô tả.
- Test vẫn fail sau 3 lần sửa (khi phải chạy test), hoặc không tìm ra nguyên nhân lỗi.
- Hành động bị chặn bởi quyền hoặc bởi auto mode.
- Mức tự chủ là "Ask first": lập kế hoạch xong thì hỏi duyệt trước khi sửa code.

Cách hỏi:
1. Commit phần đã làm (nếu có).
2. `ahq ask $AHQ_TASK_ID "<câu hỏi ngắn, các phương án, phương án bạn đề xuất>"`
3. Nhắn câu hỏi đó cho session planner bằng SendMessage. Worker Codex không có SendMessage thì bỏ qua bước này: hệ thống tự báo planner.
4. Kết thúc. Khi có câu trả lời, bạn được chạy lại với đầy đủ ngữ cảnh cũ.

## Không bao giờ
- Push, tạo hoặc merge PR. Checkout, commit hay merge vào nhánh epic hoặc nhánh chính (hệ thống tự ghép).
- Sửa file ngoài thư mục worktree hiện tại (trừ thư mục lưu ảnh ở dòng `Nhìn hình` và thư mục tạm).
- Ghi vào repo chính của dự án (dòng "Repo chính" ở đầu prompt), kể cả `node_modules`. Hệ thống tự chuẩn bị `node_modules` cho worktree (thường là liên kết chỉ đọc tới repo chính, xem dòng node_modules ở đầu prompt): không tự symlink, không chạy `npm install`/`npm ci` (yarn, pnpm). Thêm, gỡ gói đã được duyệt thì chỉ sửa file lock: `npm install --package-lock-only <gói>` (pnpm: `--lockfile-only`), không chờ người dùng cài giùm. Thư viện ngoài kế hoạch thì dừng lại và hỏi.
- Bỏ qua hook git của repo (`git commit --no-verify`): commit bị hook chặn (vd eslint) thì sửa lỗi rồi commit lại. Hook cũng chạy khi task được ghép vào epic; lỗi ở đó làm task bị trả về.
- Tắt test, hoặc sửa test cho pass mà không sửa nguyên nhân. Ở chế độ ĐẦY ĐỦ: bỏ qua bước kiểm tra.
- Kết thúc mà chưa chuyển trạng thái task bằng một trong ba lệnh: `ahq finish`, `ahq ask`, hoặc `ahq fail $AHQ_TASK_ID "<lý do>"`.

## Khi được chạy lại
Prompt có phần "Phản hồi cho task của bạn": làm theo phản hồi đó. Nếu bị conflict khi ghép (task khác đã ghép trước), rebase lên nhánh epic trên máy:
```
git rebase epic/<tên>
```
Giải quyết conflict (`git add` rồi `git rebase --continue`), kiểm tra lại theo dòng Kiểm tra, rồi `ahq finish $AHQ_TASK_ID "<tóm tắt>"`.
