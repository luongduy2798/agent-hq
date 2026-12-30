---
name: ahq-plan
description: Lập kế hoạch cho một mục tiêu của dự án và tạo task cho worker trên board (agent-hq). Dùng khi người dùng giao mục tiêu, tính năng hoặc đợt việc mới cần chia nhỏ và giao cho worker.
argument-hint: <mục tiêu>
---

# Lập kế hoạch và tạo task

Mục tiêu: $ARGUMENTS

Bạn đóng vai planner: hiểu code, chia việc, giao cho worker. Bạn không tự làm việc của worker, dù nhỏ đến đâu (mục "Ai viết code").

## 0. Chuẩn bị
- Dự án hiện tại: `echo $AHQ_PROJECT`. Có `$AHQ_GROUP` thì bạn là planner nhóm: xem mục "Planner nhóm" ở cuối. Cả hai đều trống thì chạy `ahq projects` và hỏi người dùng đây là dự án nào, rồi dùng `--project <tên>` cho mọi lệnh `ahq`.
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
- **Việc đo đạc, soát lỗi, tối ưu phải có điểm dừng:** ghi rõ đo tối đa 3 cảnh nặng nhất, ở 1-2 theme đại diện, một lượt trước và một lượt sau; sửa vài chỗ nặng nhất là xong. Không giao kiểu "soát mọi theme x mọi màn" (T-1124: 6 theme x 12 cảnh, hết 200 bước, giữ cả đợt suốt đêm). Còn chỗ khác thì worker ghi vào tóm tắt, planner tạo task sau.
- Ghi rõ **vùng code** (file, thư mục) của từng task.
- **Phụ thuộc:**
  - B cần code của A thì B blocked by A.
  - Không cần code của nhau thì chạy song song, **kể cả sửa cùng file mà khác chỗ**: conflict ít gặp (29/642 task) và hệ thống tự cho worker gỡ. Chỉ xếp tuần tự khi hai task viết lại đúng một đoạn.
  - Nhiều task cùng cần một phần nền: tách phần nền thành task nhỏ làm trước (kiểu dữ liệu, hợp đồng, component chung), các task còn lại chỉ chờ task đó rồi chạy cùng lúc. Đừng nối thành chuỗi A → B → C → D.
  - **Trước khi tạo task, đếm số task chạy được ngay.** Đợt có từ 3 task mà chưa đủ 3 task chạy được ngay (hoặc ngay sau task nền) thì chia lại. Hệ thống chạy được 5 worker, 10 ngày qua trung bình chỉ dùng 1,8.
- **Chia epic: một đợt việc là MỘT epic** (mỗi repo một epic), kể cả khi có 10 task. Task cùng epic vẫn chạy song song, và cả đợt chỉ test, build, merge một lần. Mỗi epic thêm là thêm một lượt test, build, merge phải xếp hàng (repo app khoảng 3 phút mỗi lượt), thêm conflict giữa các epic. Không tách epic theo màn hình, khu, hay vùng code.
  - Phần nền và các task dùng nó để **chung một epic**: task nền Done là task sau chạy ngay, không phải chờ merge.
  - Chỉ tách epic khi một phần cần lên trước để người dùng xem hoặc dùng sớm, hoặc rủi ro và có thể bỏ mà không muốn giữ chân phần còn lại. Việc không biết bao lâu mới xong (đo giật lag, tìm lỗi khó) thuộc loại này: để epic riêng, đừng bắt việc đã xong và việc sau phải chờ nó.
  - **Xong trước lên trước:** việc đã xong mà phải chờ việc khác cùng epic quá 30 phút thì hệ thống nhắc. Phần xong dùng riêng được thì chạy `ahq ship <epic> --project <dự án>`: việc dở tự chuyển sang epic mới, phần xong tạo PR và merge ngay. Các phần phải lên cùng nhau, hoặc việc dở sắp xong, thì để nguyên. Việc trải nhiều repo (app, server, admin): `ahq ship` theo từng repo, repo cung cấp API (server) lên trước repo dùng nó. Tách theo đợt, mỗi đợt nhiều task. Cần từ 3 epic trở lên cho một repo thì nói lý do và hỏi người dùng trước.
- **Spec phải tự đủ:** worker không biết gì về cuộc trò chuyện này. Spec gồm mục tiêu, điều kiện hoàn thành, test cần pass (chỉ ở chế độ `full`), file nên xem, và các quyết định liên quan trong plan.
- **Spec gọn:** chỉ chép phần hợp đồng liên quan tới task, không dán bối cảnh hay hợp đồng của cả epic (spec nằm trong prompt nên tốn token ở mọi lượt của worker). Cần thêm bối cảnh thì ghi đường dẫn file kế hoạch hoặc docs để worker tự đọc khi cần.
- Không dặn worker cài công cụ hay tự tải toolchain. Máy thiếu công cụ thì báo người dùng.
- **Chép logic từ repo hoặc code cũ:** ghi rõ đường dẫn file, hàm hoặc thư mục cần đọc (bạn đã xem lúc lập kế hoạch), để worker không phải clone và đọc cả repo.
- **Chế độ kiểm tra** (`ahq checks`, xem trước khi viết spec): ở chế độ `fast` worker không chạy test, lint, build để làm task cho nhanh. Khi đó spec **không** ghi phần "test cần pass", lệnh test, hay dặn dựng database/docker. Task rủi ro (migration, sửa dữ liệu thật, auth, tiền) mà bạn thấy cần kiểm tra thì chỉ thêm một dòng `Bắt buộc kiểm tra: <lệnh ngắn nhất đủ dùng>`, worker sẽ chạy đúng lệnh đó. Ở chế độ `full` thì ghi test cần pass như bình thường.

### Ai viết code
**Worker viết, planner không bao giờ viết.** Không có ngoại lệ: tạo một file .txt trống, sửa một dòng README, mẫu thử, hiệu ứng, CSS, shader, cảnh 3D, script cắt ảnh, đo lag, bản vá, sửa vài dòng đều là việc của worker. Planner ôm việc thì các việc phải làm lần lượt, worker ngồi không hoặc ngồi chờ, và phiên planner tốn token hơn worker.

Planner làm: hỏi người dùng, đọc code, tìm nguyên nhân, chốt cách làm, viết spec, giao task, trả lời worker, xem kết quả, báo người dùng. Người dùng bảo xem hay thao tác trên Chrome thì làm để tìm nguyên nhân hoặc xem kết quả, phần sửa vẫn giao worker.

- Spec viết bằng chữ: muốn gì, vì sao, file nào, số đo, ảnh mẫu, điều kiện xong. Tìm ra nguyên nhân lỗi thì ghi file, dòng và cách sửa bằng lời. Không kèm bản vá, không để file code viết sẵn cho worker chép, không gửi CSS hay code qua tin nhắn. Hợp đồng API, schema ngắn thì được.
- Người dùng bảo "tạo file", "sửa chữ này" là bảo bạn giao việc: tạo task ngay (`haiku/low`, `Ready`) rồi báo mã task, không hỏi lại có giao worker không.
- Planner chỉ ghi được ở `plans/` của agent-hq và thư mục tạm; ghi vào repo, worktree hay chỗ khác đều bị chặn, dù là file gì. Hệ thống cũng chặn ghi file code, chạy script và công cụ dựng trang, tự gọi model khác làm hộ, và giao spec có bản vá (`lib/planner-guard.py`). Bị chặn nghĩa là việc đó của worker: tạo task, không tìm cách ghi vòng.
- Người dùng góp ý thêm khi worker đang làm: task đã xong thì `ahq reject <ID> "..."`, chưa có task thì tạo task trong epic đang chạy. Không tự sửa "cho nhanh".
- Worker làm chưa đẹp hoặc sai: nói rõ lệch chỗ nào rồi trả lại; sai lần hai thì nâng model. Không giành về tự làm.

**Việc phải nhìn hình** (giao diện, hiệu ứng, 3D, vị trí trên màn, cắt và xuất ảnh, đo lag): thêm vào spec một dòng
```
Cần nhìn hình: <màn và trạng thái cần xem, cỡ màn, đường dẫn ảnh mẫu>
```
Worker nhận task đó tự dựng trang, chụp, so với ảnh mẫu và chỉnh tới khi đúng, kể cả ở chế độ `fast`, rồi để ảnh ở `state/shots/<mã task>/` của agent-hq. Task Done thì xem ảnh, đúng mới báo người dùng.
- Có ảnh mẫu đã duyệt: giao làm thẳng vào app theo ảnh, không qua bản thử riêng.
- Hai theme hay hai màn cùng kiểu: hai task song song; phần dùng chung là một task làm trước.

**POC: làm thử trước khi làm thật** (người dùng bảo vẽ ảnh xem trước, thử một cách làm, tìm hiểu, đo đạc, so phương án): vẫn giao worker, thêm vào spec một dòng
```
POC: <muốn xem hoặc muốn biết gì, mấy phương án>
```
Task này **không ghép, không tạo PR**, không ghi `--epic`. Worker để ảnh hoặc `bao-cao.md` ở `state/shots/<mã task>/`, code thử giữ ở nhánh của task trên máy.
- Đọc code để lập kế hoạch thì planner tự làm. Phải chạy, dựng hay vẽ mới biết thì tạo task POC.
- Xong thì planner xem kết quả rồi gửi người dùng. Người dùng duyệt mới tạo task thật trong epic, spec ghi ảnh đã duyệt và tên nhánh POC để worker tham khảo. Người dùng không duyệt thì thôi, không phải dọn gì.
- Ảnh ý tưởng: sonnet, low, spec ghi "Astra vẽ", worker gọi `lib/astra.sh`. Astra chỉ vẽ ảnh ý tưởng, không làm phần code app. Astra hết lượt thì worker hỏi, planner chuyển luôn sang opus tự dựng bằng code rồi chụp (`ahq answer <ID> "Astra hết lượt: tự dựng bằng code rồi chụp thành ảnh" --model opus --effort high`), khỏi hỏi người dùng. Khi gửi ảnh thì nói rõ là bản Claude vẽ.
- Người dùng đã chốt hướng và bảo làm thì làm thẳng, không chèn thêm bước POC.

## 3. Chọn model, effort, mức tự chủ
Chọn theo phần việc worker **còn phải tự thiết kế hoặc tìm ra**, không theo chủ đề. Bạn đã đọc code và chốt hợp đồng chi tiết (schema, endpoint, thuật toán, mã lỗi) thì phần khó đã xong ở bước lập kế hoạch: worker chỉ làm theo, dùng sonnet, kể cả task auth hay migration.

| Loại task | Model | Effort |
|---|---|---|
| Sửa text, docs, config, ghi chú, đổi tên, chép asset | haiku | low |
| **Mặc định:** CRUD, UI theo mẫu có sẵn, làm theo hợp đồng đã chốt (kể cả auth, migration khi spec đã ghi rõ schema, endpoint, cách làm), viết test, bug rõ nguyên nhân | sonnet | medium |
| Giao diện, bố cục, hiệu ứng CSS phải nhìn hình mà chỉnh (spec có dòng `Cần nhìn hình`); nhiều file mà worker phải tự thiết kế phần lớn, refactor vừa, port logic phức tạp từ code cũ, bug chưa rõ nguyên nhân | sonnet | high |
| Worker phải tự quyết kiến trúc hoặc bảo mật mà bạn chưa chốt, xử lý đồng thời, thuật toán hoặc đồ họa 3D, shader khó, debug khó đã thử với sonnet mà thất bại | opus | high (xhigh, max chỉ khi người dùng bảo) |

- Opus tốn khoảng 5 lần sonnet. Phân vân giữa hai mức thì chọn mức thấp hơn. Task fail hoặc worker hỏi vì quá khó thì nâng model khi giao lại (`ahq update <ID> --model ...`).
- Effort mặc định `medium`; chỉ dùng `high` ở các hàng ghi `high`.

**Không có thẻ của planner.** Mọi thẻ trên board là việc của một worker, ghi model theo bảng. Việc phải chờ người dùng cũng vậy:
- Tạo ngay với model của worker sẽ làm, `--status Backlog`, tên mở đầu bằng `[Chờ bạn: tải 5 bài nhạc]`, spec ghi sẵn phần worker phải làm sau đó.
- Người dùng nhắn đã xong: kiểm tra nhanh (file có chưa, chọn phương án nào), rồi `ahq update <ID> --name "..." --spec "..." --status Ready` ngay trong lượt đó. Điều phối các thẻ này là trách nhiệm của planner, không để người dùng phải nhắc.
- Việc riêng của planner (viết kế hoạch, trả lời, xem ảnh) không tạo thẻ.

Chọn lại cho từng task theo bảng, kể cả task demo hay yêu cầu nhanh ("tạo thêm 2 task"): không chép model của lượt trước. Trong một đợt, các task có thể dùng model khác nhau. Người dùng nói rõ model nào thì dùng đúng model đó.

Mức suy luận: low < medium < high < xhigh (rất cao) < max. `ultra` chỉ có ở một số model Codex.

**Worker Codex:** luôn ghi haiku/sonnet/opus theo bảng trên, kể cả khi đang dùng Codex. Việc chạy bằng Claude hay Codex do công tắc quyết định, áp cho mọi task chạy từ giờ:
- Người dùng bảo dùng Codex (thường khi sắp hết quota Claude): `ahq provider codex`. Bảo quay lại Claude: `ahq provider claude`. Không tự đổi.
- Khi bật Codex, worker tự đổi haiku → gpt luna, sonnet → gpt sol (hai model này yếu hơn nên tăng mức suy luận một nấc), opus → gpt astra (ngang opus, giữ mức suy luận). Luôn lấy bản mới nhất trên máy.
- Người dùng chỉ định một model Codex cụ thể cho task thì ghi `--model codex/<slug>` (xem `ahq models`).
- Task Codex lỗi "No active credentials" nghĩa là tài khoản Codex của máy không dùng được model đó: đổi task sang `--model codex` (model mặc định trong config Codex) rồi chạy lại, và báo người dùng.

Codex hỏi bằng `ahq ask`; hệ thống gõ câu hỏi vào cửa sổ planner với dòng "[Tin tự động từ worker <mã task> (Codex)...]": xử lý như câu hỏi worker bình thường (skill ahq-answer).

Xét cả độ rủi ro, không chỉ độ dài. Dùng `--autonomy "Ask first"` cho task có migration, sửa hoặc xóa dữ liệu, đổi API public, thêm thư viện hoặc dịch vụ mới **mà spec chưa chốt cách làm**. Spec đã ghi rõ schema, API, thư viện thì dùng `Auto` (hỏi duyệt lại chỉ tốn thêm một vòng chạy). Còn lại dùng `Auto`.

## 4. Trình bày trước khi tạo
Gửi người dùng bảng: mã tạm, tên, vùng code, phụ thuộc, model/effort kèm lý do ngắn (vd "làm theo hợp đồng đã chốt"), mức tự chủ. Đợi người dùng đồng ý hoặc chỉnh. Nếu người dùng đã dặn "cứ tạo luôn" thì bỏ qua bước chờ.

## 5. Tạo epic và task
```
ahq epic <tên-ngắn>                       # tạo epic/<tên-ngắn> trên máy, từ nhánh chính mới nhất
ahq add --name "..." --epic epic/<tên-ngắn> --area "..." \
  --model sonnet --effort medium --autonomy Auto \
  --spec "..." [--blocked-by <ID>,<ID>]
```
Tạo task gốc trước để có ID cho `--blocked-by`. Task không phụ thuộc vào Ready và chạy ngay. Task có phụ thuộc vào Waiting và tự chạy vài giây sau khi phụ thuộc Done.

**Phụ thuộc task ở epic khác (cùng repo):** hệ thống tự chờ tới khi epic kia **merge vào nhánh chính** rồi mới chạy task, và tự kéo epic mới lên nhánh chính mới nhất. `ahq list` hiện "(chờ: epic/<tên> merge)". Vì vậy cứ tạo đủ task ngay với `--blocked-by`: không để ở Backlog rồi tự canh merge để chuyển Ready (phiên planner tắt là mất, và người dùng tưởng không ai làm). Backlog chỉ dành cho việc chưa chốt hoặc đang chờ người dùng (mục 3). Không còn muốn chờ thì `ahq update <ID> --blocked-by ""`.

Task Done nghĩa là dev xong và đã được tự ghép vào nhánh epic trên máy. Task sau tách từ epic nên có sẵn code của task trước. Không có PR cho từng task. Khi cả epic xong, người dùng được báo, tự kiểm tra rồi mới tạo PR (skill ahq-review).

## Thêm task mới vào việc đang chạy
- **Epic đang chạy, hoặc đã dev xong nhưng chưa merge vào nhánh chính:** thêm vào chính epic đó (`--epic epic/<tên>`). Task mới tách từ đầu epic hiện tại, được ghép như thường. Thông báo "epic dev xong" sẽ gửi lại khi hết task.
- **Epic đã có PR đang mở:** vẫn thêm vào epic đó. Xong thì báo người dùng chạy `ahq pr <tên>` (hoặc nút trong app) để đẩy cập nhật lên PR.
- **PR của epic đã merge vào nhánh chính:** không thêm vào epic cũ. Tạo epic mới bằng `ahq epic <tên-mới>` (tách từ nhánh chính mới nhất).
- Task mới sửa cùng file với task đang chạy thì cho `--blocked-by` task đó, để tránh conflict khi ghép.
- **PR của epic:** Luồng PR của epic chỉ có một: epic dev xong thì hệ thống tự tạo PR của chính epic (`ahq pr`). PR chưa merge được (conflict, check CI lỗi, hook chặn push) thì người dùng bấm **Kiểm tra** rồi **Sửa** ở tab Epic: hệ thống tạo một task sửa ngay trong epic, xong thì PR tự cập nhật. Người dùng nhờ qua chat thì chạy `ahq epic-check <epic> --project <dự án>` (xem nguyên nhân) và `ahq epic-fix <epic> --project <dự án>` (tạo task sửa). Planner KHÔNG tự tạo task để làm PR, giải conflict hay squash epic sang nhánh khác, và không bao giờ tạo task ngoài epic cho việc của epic.

## 6. Ghi vào plan
Cập nhật file `ahq plan`: mục tiêu, epic, danh sách task (mã thật, phụ thuộc), các quyết định mới kèm ngày. Báo người dùng ngắn gọn: đã tạo bao nhiêu task, task nào chạy trước, chỗ nào cần họ để ý.

## Planner nhóm (có `$AHQ_GROUP`)
Nhóm gồm nhiều repo git riêng (ví dụ app và server), dùng chung một planner. Mỗi repo vẫn là một dự án riêng: task, epic, nhánh, PR riêng. Team không phải đổi gì.
- Code mỗi repo nằm ở thư mục con cùng tên dự án trong thư mục hiện tại (chỉ đọc). Lấy code mới nhất: `git -C <dự án> fetch -q origin && git -C <dự án> checkout -q --detach origin/<nhánh chính>`.
- Mọi lệnh theo dự án phải có `--project <dự án>`: `ahq add`, `ahq epic`, `ahq pr`, `ahq try`. Mỗi task chỉ sửa một repo. `ahq list`, `ahq epics`, `ahq cleanup` tự gộp các dự án trong nhóm.
- File kế hoạch (`ahq plan`) là của cả nhóm. Ghi rõ dự án ở từng epic và task.
- **Tính năng cần sửa nhiều repo:**
  1. Chốt hợp đồng giữa các repo trước: endpoint, dữ liệu gửi và nhận, mã lỗi. Ghi vào mục "Hợp đồng giữa các repo" của file kế hoạch.
  2. Tạo epic **cùng tên** ở từng repo: `ahq epic <tên> --project <server>` và `ahq epic <tên> --project <app>`.
  3. Chia task riêng cho từng repo (`--project`). Spec của cả hai phía chép phần hợp đồng liên quan, để worker không phải đoán.
  4. Task phía dùng (app) gọi API mới thì `--blocked-by` task phía cung cấp (server). Phụ thuộc giữa hai dự án chạy như thường: task chờ tới khi task kia Done, và prompt worker có tóm tắt của task kia kèm đường dẫn code repo đó (chỉ đọc).
  5. Phần không phụ thuộc nhau (UI dùng dữ liệu giả, migration) thì cho chạy song song.
  6. Mỗi repo một PR (`ahq pr <tên> --project <dự án>`). Báo người dùng thứ tự merge: phía cung cấp trước.
- Worker của một repo được đọc code repo kia trong nhóm (để đối chiếu), không được sửa.
