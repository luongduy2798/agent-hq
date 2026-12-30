# Agent HQ

Giao việc cho Claude Code như giao cho một đội: bạn nhắn mục tiêu cho **planner**, planner chia thành task, nhiều **worker** làm song song trên bản sao riêng của repo, xong thì ghép lại và tạo PR.

**Đi nhanh:** [Cài đặt](#cài-đặt) · [Hệ thống gồm gì](#hệ-thống-gồm-gì) · [Luồng chạy](#luồng-chạy) · [Dùng hằng ngày](#dùng-hằng-ngày) · [App](#app-agent-hq) · [Xử lý sự cố](#xử-lý-sự-cố) · [Chi tiết bên trong](#chi-tiết-bên-trong)

## Cài đặt
macOS và Linux (x86_64, có systemd), dán vào Terminal:
```bash
curl -fsSL https://github.com/luongduy2798/agent-hq/releases/latest/download/install.sh | sh
```
Windows 10, 11 (64-bit), dán vào PowerShell:
```powershell
irm https://github.com/luongduy2798/agent-hq/releases/latest/download/install.ps1 | iex
```
Trên Windows, app là app Windows bình thường, còn planner và worker chạy trong WSL 2 (Linux có sẵn của Windows). Máy chưa có WSL thì lệnh trên chỉ cách cài: mở PowerShell quyền admin chạy `wsl --install -d Ubuntu`, khởi động lại máy, mở Ubuntu đặt tên và mật khẩu, rồi chạy lại lệnh cài. Repo nên để trong WSL (ví dụ `~/Projects`, hộp chọn thư mục của app mở sẵn ở đó); repo ở ổ C: vẫn chạy nhưng chậm hơn nhiều.

Cài xong app tự mở và dẫn qua ba bước: công cụ và tài khoản, board, dự án. Cần có tài khoản Claude trả phí và tài khoản GitHub của bạn.

| Board | Hợp với | Cần gì |
|---|---|---|
| **Trên máy này** | Dùng một mình, ngồi ở máy | Không cần gì, app tự chạy board |
| **Trên server** | Muốn mở board từ điện thoại, máy khác | Một server Linux có Docker và một subdomain. App hướng dẫn từng bước |

Có bản mới thì app báo, bấm **Cập nhật**. Chạy lại lệnh cài cũng được. Cấu hình, kế hoạch, dữ liệu board nằm ở `~/.agent-hq` và không bị đụng tới khi cập nhật.

## Hệ thống gồm gì

| Thành phần | Là gì | Model |
|---|---|---|
| **Planner** (mỗi dự án một) | Session Claude Code trực trong tmux, nắm code và kế hoạch. Lập kế hoạch, tạo task, trả lời worker, xử lý khi có lỗi hoặc kẹt. Không viết code | Opus |
| **Dispatcher** (trong app ghi là **Chạy task**) | Tác vụ nền chạy mỗi 2 phút, và chạy ngay mỗi khi task đổi trạng thái. Mở worker cho task sẵn sàng, nhắc planner khi có câu hỏi, lỗi hoặc chỗ kẹt, dọn thứ đã xong | Không dùng model |
| **Worker** (mỗi task một) | `claude -p` trong git worktree riêng. Code, chạy test, commit, `ahq finish`, rồi được tự ghép vào nhánh epic trên máy. Hoặc dừng lại hỏi | Planner chọn theo từng task |
| **Board** ([board/](board/README.md)) | Service riêng (SQLite + web kanban), chạy ngay trên máy hoặc trên server. Lưu trạng thái, phụ thuộc, câu hỏi, PR, chi phí. | Không dùng model |
| **Bạn** | Giao mục tiêu, trả lời câu hỏi planner không tự quyết được, xem kết quả rồi merge PR (hoặc bật tự merge) | |

Vài từ hay gặp: **epic** là nhóm task của cùng một tính năng, lên chung một PR. **POC** là bản xem trước để bạn duyệt, chưa ghép vào code. **Worktree** là bản sao riêng của repo cho từng task, nên nhiều worker làm cùng lúc không đụng nhau.

## Luồng chạy
Màu trong hình: **xanh dương** là bạn, **cam** là AI (tốn token), **xanh lá** là script chạy nền (không tốn token).

### Từ lúc nhắn việc tới lúc merge
<p align="center">
  <img src="docs/luong-chinh.png" width="430" alt="Luồng chính, 5 bước. 1: bạn nhắn việc cho planner. 2: planner đọc code, chia thành task, đưa lên board. 3: dispatcher mở worker, mỗi task một worker. 4: worker viết code trong bản sao riêng của repo, vướng thì hỏi planner, planner không tự quyết được thì hỏi bạn. 5: task xong được ghép vào epic, cả epic xong thì tự tạo PR, bạn merge hoặc bật tự merge.">
</p>

### Mã task

Mỗi planner có một tiền tố và đếm từ 1: planner `shop` có task SHO-1, SHO-2... Mã này dùng ở mọi nơi: board, app, tin nhắn, nhánh, commit, log.

- App điền sẵn tiền tố lấy từ tên planner. Trùng với planner khác thì tự lấy thêm chữ.
- Đổi ở Cài đặt, mục Dự án (hoặc `ahq prefix shop SHOP`). Chỉ task mới theo tiền tố mới, task cũ giữ mã cũ.
- Task tạo từ trước khi có tiền tố giữ mã dạng T-12.

### Có chuyện thì ai lo
Ba tầng: hệ thống tự lo trước, không được thì tới planner, planner không quyết được mới tới bạn. Số trong hình là mức mặc định.
<p align="center">
  <img src="docs/co-chuyen-thi-ai-lo.png" width="430" alt="Ba tầng xử lý. Hệ thống tự lo: conflict, check CI lỗi, worker chết hoặc hết số bước, hết lượt dùng Claude, task bị sót, planner bị tắt. Planner xử lý: câu hỏi của worker, task lỗi, POC xong, việc bị kẹt quá lâu. Bạn quyết: hướng sản phẩm, tiền, bảo mật, dữ liệu thật, production, việc phải chính bạn thao tác. Planner không nói được thì hệ thống báo thẳng bạn qua app và web board.">
</p>

Chi tiết từng trạng thái, từng ngưỡng ở mục [Vòng đời task](#vòng-đời-task).

## Dùng hằng ngày
| Việc | Cách |
|---|---|
| Giao mục tiêu | `tmux -L ahq-planner attach -t planner`, chọn cửa sổ dự án, rồi `/ahq-plan làm đăng nhập Google` |
| Xem tình hình | Mở board trên web (`ahq open`), hỏi planner, `/ahq-status`, hoặc `ahq list --all` |
| Trả lời câu hỏi (planner báo) | Trả lời ngay trên board, nhắn planner của dự án đó, hoặc `ahq answer RED-12 "..."` |
| Lấy task từ Notion của team | Nhắn planner, ví dụ `/ahq-plan làm các task của tôi trong <link database Notion>`. Planner đọc qua Notion MCP (cần bật connector Notion cho Claude Code), tự chia việc, phụ thuộc, model rồi tạo task |
| Xem worker | `tmux -L ahq-workers attach -t workers`; log: `tail -f ~/agent-hq/logs/<mã task>.log` |
| Kiểm tra kết quả | Tab **Epic** trong app (diff, mở thư mục), hoặc thư mục `worktrees/epic/<dự án>/<tên>` (trường `worktree` trong `ahq epics`). PR vào nhánh chính tự tạo khi epic hết task mở; tắt bằng `AUTO_PR=0`, khi đó tự tạo bằng `ahq pr <tên>` hoặc nút Tạo PR |
| Thêm task vào epic đang làm | `/ahq-plan` như thường: planner thêm vào epic chưa merge. Epic đã có PR thì chạy lại `ahq pr <tên>` để cập nhật PR |
| Thêm dự án | Mục **Dự án** ở tab Cài đặt của app, hoặc thêm dòng vào `projects.conf` rồi `./setup.sh` |
| Nhiều repo một planner | Thêm dòng vào `groups.conf`, rồi `ahq planners` (hoặc mục Nhóm dự án trong app) |
| Planner hội thoại mới | `rm state/planner-<dự án hoặc nhóm>.sid`, thoát planner (nó tự mở lại). Kế hoạch vẫn giữ |
| Tạm dừng / chạy lại | `./stop.sh` (dispatcher ngừng giao task, đóng planner và worker, task dở về Resume) / `./start.sh`. Khi tạm dừng, đăng nhập lại Mac cũng không tự chạy |
| Gỡ | `./uninstall.sh` |

Trong tmux: **Ctrl+B rồi D** để thoát xem (vẫn chạy). **Ctrl+B rồi số** để chuyển cửa sổ.
Từ điện thoại: SSH vào Mac (ví dụ qua Tailscale, bằng app Termius) rồi `tmux -L ahq-planner attach -t planner`.

## Dùng từ xa và nhiều dự án

Ở xa máy (ví dụ ở nhà): planner bật Remote Control (`PLANNER_REMOTE_CONTROL=1`, mặc định), nên mỗi planner hiện trên claude.ai/code và app Claude trên điện thoại với tên `planner-<dự án>` (hoặc `planner-<nhóm>`). Nhắn cho planner như ngồi ở máy: giao mục tiêu, hỏi tình hình, xem epic, tạo PR, `ahq dispatch` để task Ready chạy ngay. Board web dùng để xem và kéo task, trả lời câu hỏi của worker. Máy chạy Agent HQ cần bật và có mạng.

Mỗi dự án có planner riêng (một cửa sổ tmux, session Claude, file kế hoạch `plans/<dự án>.md`), trừ dự án nằm trong nhóm (xem dưới). Board, dispatcher và giới hạn `MAX_WORKERS` dùng chung: dispatcher chia lượt giữa các dự án, dự án đang chạy ít worker được ưu tiên, nên một dự án nhiều task không chiếm hết chỗ.

### Nhóm dự án (nhiều repo, một planner)
Ví dụ app và server là hai repo git riêng nhưng hay làm chung tính năng. Mỗi repo vẫn là một dự án trong `projects.conf`, có task, epic, nhánh, PR riêng, nên team không phải đổi gì. Chỉ planner là chung.
- Khai báo trong `groups.conf` (mẫu: `groups.example.conf`), dòng `tên-nhóm|dự-án-a,dự-án-b`, rồi chạy `ahq planners`. Hoặc dùng mục **Nhóm dự án** ở tab Cài đặt của app.
- Planner nhóm chạy ở cửa sổ `planner:<nhóm>`, session `planner-<nhóm>`, file kế hoạch `plans/<nhóm>.md`. Code mỗi repo nằm ở thư mục con cùng tên.
- Tính năng sửa cả hai repo: planner ghi hợp đồng API vào file kế hoạch, tạo epic cùng tên ở từng repo, và cho task phía dùng (app) `--blocked-by` task phía cung cấp (server). Phụ thuộc giữa hai dự án chạy như thường. Worker của repo này được đọc code repo kia (chỉ đọc).
- Mỗi repo một PR. Planner nhắc thứ tự merge: phía cung cấp trước.
- Quy tắc: tên nhóm khác tên mọi dự án, nhóm có ít nhất 2 dự án, mỗi dự án thuộc tối đa một nhóm. `ahq groups` liệt kê nhóm và báo dòng sai. Muốn xóa một dự án trong nhóm thì bỏ nó khỏi nhóm trước.

## App Agent HQ
App Electron trong [app/](app) gom mọi thứ vào một cửa sổ:
- **Board:** nhúng board web (đăng nhập một lần, app nhớ phiên).
- **Planner:** chọn dự án hoặc nhóm dự án (chấm xanh = planner đang chạy), xem repo, nhánh chính, mở file kế hoạch, terminal vào planner; mở planner nếu chưa chạy.
- **Workers:** lọc theo dự án, log từng task (nhóm theo dự án, kèm model/effort), terminal vào worker đang chạy.
- **Hệ thống:** một trạng thái tổng (Đang chạy / Đã tạm dừng / Chưa chạy đủ) kèm đúng nút cần bấm (Dừng hoặc Start), lượt dispatcher tới, chi tiết tmux/launchd/board, nút Cài lại.
- **Board:** thanh trên có đếm ngược tới lượt dispatcher và nút **Chạy ngay**: task kéo sang Ready trên web chạy luôn, không phải đợi lượt 2 phút. Dashboard web cũng hiện "Lượt tới" (đưa chuột vào để xem các lượt gần đây), vì dispatcher báo mỗi lượt chạy lên board.
- **Cài đặt:** sửa `config.env`, `projects.conf` và nhóm dự án (`groups.conf`).

Đóng cửa sổ thì app vẫn nằm trên thanh menu (chữ **AHQ**, kèm số câu hỏi đang chờ). App báo bằng thông báo macOS khi có task cần trả lời hoặc bị lỗi.

Terminal trong app gắn vào tmux qua một phiên phụ, nên đóng app không làm dừng agent nào. Agent vẫn do launchd và tmux chạy như trước. Planner và worker ở hai tmux server riêng (socket `ahq-planner`, `ahq-workers`), mỗi server là một tác vụ launchd riêng (`com.agenthq.tmux-planner`, `com.agenthq.tmux-workers`, tự tạo lần đầu chạy). Worker chạy app có giao diện (vd Blender) có thể bị macOS Force Quit kèm mọi tiến trình cùng nguồn khởi động; tách tác vụ launchd thì chỉ server worker chết, planner và Remote Control vẫn sống. launchd mở lại server bị giết sau vài giây và tự mở lại phiên (trừ khi đang tạm dừng); task của worker chết giữa chừng về Resume, chết lần hai thì Failed.

Build và cài:
```bash
cd app && npm install && npm run dist   # tạo release/Agent HQ-<phiên bản>-arm64.dmg
```
Mở file .dmg rồi kéo **Agent HQ** vào Applications. App ký ad-hoc, nên lần mở đầu tiên cần chuột phải rồi chọn **Open** (hoặc vào System Settings → Privacy & Security → Open Anyway). Chạy thử khi đang phát triển: `npm start`.

## Cần biết
- **Chỗ để repo:** nên nằm ngoài Documents, Desktop, Downloads. macOS không cho tác vụ nền đọc các thư mục đó. Khi tmux đang chạy (mở từ app hoặc Terminal), lượt định kỳ của dispatcher tự chuyển sang tmux để có quyền. Nếu git vẫn không đọc được repo thì lệnh dọn bỏ qua dự án đó, không xóa gì.
- **Xóa dự án:** nút **Xóa** ở tab Cài đặt của app, hoặc `ahq remove-project <tên> [--delete-tasks]`. Lệnh đóng planner, xóa worktree và state của dự án, cất `plans/<tên>.md` vào `plans/archive/`, bỏ khỏi `projects.conf` và xóa dự án trên board (mặc định hủy task còn mở và giữ task cũ để tra cứu; `--delete-tasks` xóa hẳn). Thư mục repo và nhánh trên GitHub giữ nguyên.
- **Máy phải thức:** bật **Prevent automatic sleeping when the display is off** trong System Settings > Energy (hoặc Battery > Options).
- **Planner mới:** dặn "Tìm hiểu repo và ghi phần Ghi chú về codebase vào file kế hoạch".

## Xử lý sự cố
- **Board trên máy không chạy:** xem `logs/board.log`, rồi `lib/board-local.sh restart`.
- **Không kết nối được board:** `curl -fsS "$AHQ_URL/healthz"`; lỗi 401 nghĩa là `AHQ_TOKEN` khác `API_TOKEN` của board.
- **Không thấy worker chạy:** xem `logs/agent-hq.log` và `logs/launchd-dispatcher.log`. Chạy thử `./dispatcher.sh`.
- **Worker lỗi ngay:** xem `logs/<mã task>.err`. Nếu báo không nhận ra một flag, chạy `claude update`.
- **Task kẹt ở In progress sau khi khởi động lại máy:** `ahq status <id> Resume` (hoặc `Ready` để làm lại).
- **Planner liên tục thoát:** xem cửa sổ planner trong tmux. Thử `rm state/planner-<dự án>.sid`.
- **Worktree thừa:** dispatcher tự dọn worktree của task Done/Cancelled. Còn sót thì `git -C <repo> worktree list`, rồi `git -C <repo> worktree remove --force <đường dẫn>`. Epic đã merge mà chưa được dọn: `ahq cleanup <tên> --dry-run` để xem lý do.
- **Sửa skill:** sửa trong `skills/`, rồi chạy lại `./setup.sh` để copy sang `~/.claude/skills`.

## Chi tiết bên trong
Phần dưới dành cho người muốn hiểu sâu hoặc sửa hệ thống. Dùng bình thường thì không cần đọc.

### Vòng đời task
```
Backlog ─(planner viết spec)─▶ Waiting ─(phụ thuộc Done)─▶ Ready ─▶ In progress ─ahq finish─▶ Review ─(tự ghép vào epic)─▶ Done
                                                                            │                               └─conflict─▶ Resume (worker rebase)
                                                                            └─▶ Needs approval ─ahq answer─▶ Resume ─▶ In progress
```
- **Review** = worker đã dev xong, đang được ghép (squash) vào nhánh epic trên máy, chỉ trong vài giây. **Done** = đã ghép vào epic. Task phụ thuộc chạy ngay sau đó và có sẵn code này.
- **Phụ thuộc task ở epic khác (cùng repo):** Done chưa đủ, vì code kia chưa có trong nhánh chính. Dispatcher giữ task ở Waiting tới khi epic kia merge (`ahq list` hiện "chờ: epic/<tên> merge"), rồi kéo epic của task lên nhánh chính mới nhất và chạy. Epic đã có commit riêng thì worker ghép nhánh chính vào nhánh task. Phụ thuộc khác repo thì Done là đủ.
- **Đẩy PR không chặn task khác:** hook test, build chạy vài phút trong khóa riêng (`state/pushlock-<dự án>`: mỗi dự án một lượt đẩy một lúc; `state/epiclock-<dự án>-<epic>`: epic đang test thì chưa ghép thêm task). Khóa repo chỉ giữ vài giây. Worker xong là đóng cửa sổ, PR đẩy ở nền. GitHub đã có đúng commit thì không chạy lại test.
- Ghép bị conflict (task khác đã ghép trước) thì task về **Resume** để worker `git rebase epic/<tên>`. Quá 2 lần thì chuyển Needs approval; sửa tay rồi chạy `ahq merge <mã>`.
- Không có PR cho từng task. Cả epic xong thì hệ thống tự tạo một PR vào nhánh chính (`AUTO_PR=1`, mặc định). Xem code trong tab Epic của app hoặc `worktrees/epic/<dự án>/<tên>`.
- `ahq pr` push từ worktree epic, nên hook git của repo (vd husky pre-push chạy test, build) kiểm tra đúng code epic, không phụ thuộc thư mục repo chính đang ở commit nào. Hook cần `node_modules`: file lock của epic giống repo chính thì worktree mượn `node_modules` của repo chính (symlink, không cài gì); epic đổi thư viện thì `npm ci` (yarn, pnpm) chạy trong worktree, chỉ lần đầu sau mỗi lần đổi. Thư mục hook sinh lúc cài (vd `.husky/_`) được chép từ repo chính. Hook chặn push thì có tin báo "Không tạo hoặc cập nhật được PR", chi tiết trong log của task.
- Worktree của task cũng được chuẩn bị `node_modules` và thư mục hook như trên, nên worker chạy được lint, test và hook pre-commit chạy ngay khi worker commit. Worker không được cài, gỡ gói vào `node_modules` (hook `lib/worker-bash-guard.py` chặn npm, yarn, pnpm install, ci, add, uninstall), nhưng được thêm, gỡ gói chỉ trong file lock bằng `npm install --package-lock-only` (pnpm `--lockfile-only`). Ghép task vào epic mà hook (vd eslint) chặn thì task tự về Resume kèm đúng các dòng lỗi để worker sửa; bị chặn quá 2 lần thì chuyển Needs approval. Lỗi ghép khác (mất nhánh, không tạo được worktree epic) thì có tin báo.
- **Dọn dẹp** (tự động, chỉ dọn thứ tạo lại được):
  - Task Done/Cancelled: dispatcher xóa worktree `worktrees/<mã task>` và nhánh `task/*` đã ghép vào epic. Lỗi thì lượt sau dọn lại.
  - Chạy thử ở repo chính: nút **Thử ở repo chính** trong tab Epic (hoặc `ahq try <tên>`) đưa thư mục repo của dự án sang code mới nhất của epic (detached HEAD), nên chạy được như mọi khi với .env, node_modules, IDE, extension đã load. Repo phải không có thay đổi chưa commit. **Cập nhật bản thử** lấy thêm task mới ghép vào; **Về main** (`ahq try --back`) trả repo về nhánh cũ. Epic đang được thử thì không bị dọn.
  - Epic đã merge hết vào nhánh chính (PR đã merge, hoặc merge tay) và không còn task mở: được dọn ngay khi hệ thống thấy PR epic vừa chuyển sang đã merge (lúc app mở tab Epic hoặc planner xem epic, PR được kiểm tra lại mỗi phút), và cứ 30 phút dispatcher chạy `ahq cleanup --all` để dọn nốt (hoặc bấm **Dọn epic** trong tab Epic). Lệnh này xóa worktree tích hợp của epic, nhánh `epic/<tên>` và nhánh task trên máy lẫn origin, log thô `logs/T-<số>.jsonl`, rồi ghi một dòng tổng kết vào mục "Epic đã xong" của file kế hoạch (`plans/<dự án>.md`, hoặc `plans/<nhóm>.md`). Xem trước bằng `ahq cleanup <tên> --dry-run`. Kết quả ghi ở `logs/cleanup.log`.
  - **PR của epic, một luồng duy nhất:** epic dev xong → hệ thống tự tạo PR của epic (`ahq pr`: ghép main mới nhất vào epic nếu không conflict, push từ worktree epic, tạo hoặc cập nhật PR; conflict vẫn tạo PR). Tab Epic có ô PR với trạng thái: *chờ merge* (nút **Mở PR** để merge trên GitHub), *conflict*, *check lỗi*, *lỗi tạo PR* (hook chặn push), *chưa có PR*. Bấm **Kiểm tra** (`ahq epic-check`) để xem nguyên nhân: file conflict, check CI lỗi, log hook. Bấm **Sửa** (`ahq epic-fix`) để tạo một task sửa ngay trong epic (sonnet/medium, có dòng "Bắt buộc kiểm tra"); conflict thì worker nhận worktree đang dở lượt merge main và task được ghép vào epic bằng merge thật. Task sửa xong thì PR tự cập nhật. Merge PR ở đâu cũng được, epic tự chuyển "đã merge" và tự dọn. Planner không tự làm PR hay giải conflict.
  - **Tự merge (cờ `AUTO_MERGE`, mặc định `0` = tắt, bạn tự merge):** đặt `AUTO_MERGE=1` trong `config.env` (hoặc Cài đặt > Tự merge PR của epic). Sau mỗi lần `ahq pr`, khi epic hết task mở, hệ thống chạy `ahq epic-merge`: chờ check CI chạy xong (tối đa ~15 phút), không conflict, không check lỗi và GitHub báo merge được thì merge theo cách merge mặc định của bạn trên repo (chỉ merge đúng commit vừa kiểm tra). Không merge được vì conflict, check CI lỗi hoặc hook chặn push (test, build lỗi) thì tự tạo task sửa trong epic như bấm **Sửa**; task xong thì PR tự cập nhật và thử merge lại. Tự sửa tối đa 3 vòng trên cùng một nhánh chính (nhánh chính đổi, ví dụ epic khác vừa merge gây conflict mới, thì đếm lại) và 8 vòng tổng mỗi epic (đếm ở `state/epic-<dự án>-<tên>.autofix`, xóa khi merge xong), quá thì dừng và báo bạn. Ổ đĩa đầy (còn dưới 2 GB, hoặc build báo ENOSPC) thì `ahq pr` không chạy build mà báo ngay, tự merge không tạo task sửa; tab Epic hiện **ổ đĩa đầy** (nút Thử lại), ô Hệ thống hiện dung lượng còn trống (vàng dưới 5 GB, đỏ dưới 2 GB) và app báo trên Mac. Dọn đĩa xong, lượt quét tự push lại. Lỗi task không sửa được (cần review, check chạy quá lâu, GitHub từ chối) thì chỉ báo lý do và giữ PR. Luồng chính: `ahq pr` tạo hoặc cập nhật PR xong là chạy `ahq epic-merge` ngay. Dự phòng khi mất sự kiện (bật cờ sau khi epic đã có PR, máy tắt giữa chừng), mỗi lượt dispatcher quét các epic dev xong có PR mở (hoặc lỗi push, hoặc chưa từng có PR vì `ahq pr` chết giữa chừng: chạy lại `ahq pr`, mỗi 30 phút) và thử lại khi trạng thái đổi (nhánh epic, nhánh chính, lỗi push): epic xong trước khi bật cờ, hay PR bị conflict vì nhánh chính đổi sau khi tạo, cũng được tự merge hoặc tự sửa. Chạy tay được: `ahq epic-merge <tên>`.
  - Log của task không đổi quá `LOG_KEEP_DAYS` ngày (mặc định 30) bị xóa; `logs/agent-hq.log` giữ 5000 dòng cuối.
  - Giữ lại để vẫn còn ngữ cảnh: task trên board (spec, câu hỏi, trả lời, lịch sử), commit squash trong nhánh chính ("RED-12: tên" kèm tóm tắt), PR trên GitHub, file kế hoạch, `logs/<mã task>.log`, transcript của worker (`~/.claude/projects`). `ahq reject` một task đã dọn sẽ tạo lại worktree cùng đường dẫn nên worker vẫn resume được.
- **Resume** chạy lại worker bằng `--resume <session>`, nên worker nhớ những gì đã làm. Planner có thể nâng model khi trả lời.
- **Backlog** là task nháp (tạo trên web) hoặc việc đang chờ bạn. Mọi thẻ đều ghi model của worker sẽ làm, không có thẻ của planner (`ahq` từ chối `--model planner`). Bạn làm xong phần của mình thì nhắn planner, planner cập nhật spec và chuyển Ready. Dispatcher không động tới Backlog.
- Dispatcher nhận task có điều kiện (`expect_status`): nếu bạn vừa kéo task sang cột khác trên web thì nó bỏ qua, không chạy trùng.
- **Planner biết hết, bạn chỉ nghe việc lớn:** mỗi lượt (2 phút, hoặc ngay khi một worker xong) dispatcher gọi `planner_sync` (`lib/planner-events.py`):
  - Chỉ nhắn vào khung chat planner khi có việc planner phải xử lý (kẹt, lỗi, worker hỏi, POC xong). Tin mở đầu bằng "[Hệ thống agent-hq tự động báo...]". Việc chạy êm (task chạy, xong, đang tạo PR, đã merge, bạn sửa trên web, hệ thống tự gỡ conflict) không nhắn riêng mà đi kèm tin sau, ở phần "Để biết thêm" (`notify -q`). Việc do chính planner làm thì không báo lại.
  - Tìm chỗ đứng việc rồi nhắc planner (dòng `KẸT:`): còn việc mà không worker nào chạy quá 5 phút, task chờ trả lời, lỗi hoặc chưa ghép được quá `ESCALATE_AFTER_MIN` phút, worker im 20 phút, một task chạy quá 60 phút, task Ready không được chạy, task chờ một task Failed, epic xong 45 phút chưa merge. Chưa xử lý thì nhắc lại sau 15, 30, 60 rồi mỗi 120 phút. Đổi ngưỡng: `IDLE_AFTER_MIN`, `SILENT_AFTER_MIN`, `LONG_AFTER_MIN`. Việc đang chờ bạn (Backlog) và lúc hết giới hạn Claude thì không tính là đứng.
  - Gợi ý cho chạy nhanh hơn (dòng `NÊN LÀM:`): dưới 3 worker chạy quá 10 phút mà còn việc bị xếp chờ nhau (mỗi cặp nhắc một lần), và epic có việc xong nằm chờ việc khác quá 30 phút (`SHIP_AFTER_MIN`).
  - Tin chưa gửi được (planner chưa mở, đang đứng ở hộp thoại, ô nhập có chữ gõ dở) nằm ở `state/tell/` và được thử lại mỗi lượt. Quá 10 phút thì báo thẳng bạn.
  - Việc cần bạn quyết thì planner hỏi thẳng trong khung chat, kèm thông báo đẩy của app Claude trên điện thoại (`ahq escalate` ghi lên board là task đang chờ bạn, hệ thống không coi là kẹt).
  - Lúc planner không nói được (Claude hết đăng nhập, planner đứng) thì hệ thống báo thẳng bạn: thông báo và thanh bên của app, dải đỏ trên web board (`alert_user`, `state/alerts/`).
- **Phần xong lên trước:** `ahq ship <epic>` chuyển việc còn dở sang epic mới (`<epic>-2`, tách từ chính epic này nên có sẵn code, worker đang chạy không bị ngắt), rồi tạo PR cho phần đã xong. Task ở epic mới không phải chờ epic cũ merge nếu code nó cần đã có sẵn trong nhánh.
- **Worker hết số bước** (`WORKER_MAX_TURNS`, mặc định 200): tự chạy tiếp cùng phiên một lần (`WORKER_AUTO_CONTINUE`) với lời dặn chốt phần chính; vẫn chưa xong mới hỏi planner. Worker treo hoặc làm lan man thì planner chạy `ahq restart <mã> "lời dặn"`.
- Worker không được push, tạo hay merge PR, đụng vào nhánh epic, hay tự đổi trạng thái task ngoài `ahq finish/ask/fail` (chặn bằng `templates/worker-settings.json`). Việc ghép vào epic do script làm, có khóa repo nên nhiều worker xong cùng lúc không đụng nhau.

### Skill (cài vào `~/.claude/skills/`, dùng được trong mọi session Claude Code)
| Skill | Dùng khi |
|---|---|
| `/ahq-plan <mục tiêu>` | Lập kế hoạch: đọc code, chia task, phụ thuộc, chọn model/effort, tạo epic và task |
| `/ahq-answer [mã]` | Xử lý câu hỏi của worker: tự trả lời hoặc báo bạn |
| `/ahq-review [epic]` | Kiểm tra kết quả epic, trả task về sửa, tạo PR vào nhánh chính khi bạn bảo |
| `/ahq-status` | Xem tình hình, xử lý task lỗi hoặc kẹt |
| `ahq-work` | Quy trình của worker (tự nạp cho mọi worker) |
| `/ahq-setup [install\|add-project\|check]` | Cài đặt, thêm dự án, kiểm tra lỗi |

Planner trực tự dùng các skill khi nhận tin nhắn của worker. Bạn cũng gọi được skill trong bất kỳ session Claude Code nào mở trong repo, ví dụ để lập kế hoạch ngay ở máy mình. Kế hoạch lưu ở `plans/<dự án>.md`, nên session nào đọc vào cũng nắm được.

Chỉ để **một planner trực** cho mỗi dự án nhận câu hỏi của worker. Session bạn tự mở thì dùng để lập kế hoạch và xem tình hình.

### Tiết kiệm token
Mỗi worker Claude nạp khoảng 40-50 nghìn token lúc khởi động (system prompt và công cụ của Claude Code). Với task nhỏ, đây là phần lớn chi phí. Hệ thống giảm khoản này theo ba cách:
- **Gộp việc nhỏ:** planner gộp các việc vặt cùng vùng code (sửa text, vài file nhỏ, docs, config) vào một task, thay vì mỗi việc một task.
- **Dùng lại cache:** khoảng 26 nghìn token đầu prompt của worker Claude giống nhau giữa các worker cùng model. Khi nhiều worker khởi động cùng lúc, worker đầu chạy ngay và tạo cache; các worker còn lại chờ `WORKER_START_GAP` giây (mặc định 5) rồi cùng chạy, đọc phần đó từ cache, rẻ hơn khoảng 10 lần so với ghi mới. Cache còn nóng (có worker cùng model khởi động trong `WORKER_CACHE_WARM` giây, mặc định 240) thì worker mới chạy ngay. Đặt `WORKER_START_GAP=0` để tắt.
- **Tóm tắt task phụ thuộc:** task có `blocked_by` nhận tóm tắt (`ahq finish`) của các task đó trong prompt, nên ít phải đọc lại code để biết task trước đã làm gì.
- **Chế độ kiểm tra `WORKER_CHECKS`** (Cài đặt của app: "Kiểm tra khi worker làm task", xem bằng `ahq checks`):
  - `full` (mặc định): worker chạy test, lint, build và sửa tới khi pass trước khi báo xong.
  - `fast` (đang phát triển): worker không chạy test, lint, build hay typecheck, không viết test mới, không dựng database, không chụp màn hình; chỉ đọc lại diff, commit rồi báo xong. Task rủi ro thì planner ghi `Bắt buộc kiểm tra: <lệnh>` trong spec, worker chạy đúng lệnh đó. `/ahq-review` cũng không chạy test trừ khi bạn bảo.
  - Spec có dòng `POC: ...` (vẽ ảnh xem trước, thử cách làm, tìm hiểu): worker để ảnh hoặc `bao-cao.md` ở `state/shots/<mã task>/`, task Done mà không ghép, không tạo PR. Code thử giữ ở nhánh `task/...` trên máy; duyệt thì tạo task thật.
  - Spec có dòng `Cần nhìn hình: ...` (giao diện, hiệu ứng, 3D): worker tự dựng trang, chụp, so với ảnh mẫu và chỉnh, kể cả ở chế độ `fast`. Ảnh cuối nằm ở `state/shots/<mã task>/`, giữ 7 ngày.
  - Đổi có hiệu lực ngay với lần chạy worker tiếp theo.
- **Claude hết đăng nhập** (Claude Code bắt đăng nhập lại theo kỳ): trước khoảng một ngày thì một planner nhắn bạn. Hết hạn lúc đang làm thì task về Resume, dispatcher không mở worker Claude, tin cho planner được giữ lại, và bạn được báo thẳng (thông báo và thanh bên của app, dải đỏ trên web board). Đăng nhập lại xong thì tự chạy tiếp. Cờ: `state/claude-logout`.
- **Hết giới hạn sử dụng Claude** (5 giờ hoặc theo tuần): worker đang chạy dừng lại, task về Resume (không hỏi planner), và dispatcher không mở worker Claude mới tới giờ reset ghi trong câu báo (`state/claude-limit`, báo planner một lần). Task Codex vẫn chạy. Tới giờ reset, task đang dở tự chạy tiếp cùng phiên.

Model chọn theo phần việc worker còn phải tự quyết (bảng trong skill ahq-plan), không theo chủ đề: planner đã đọc code và chốt hợp đồng chi tiết thì worker chỉ làm theo, mặc định sonnet/medium (kể cả task auth, migration); việc nhẹ dùng haiku; planner không bao giờ viết code (xem bên dưới); opus chỉ khi worker phải tự quyết kiến trúc hoặc làm phần thật khó. Codex chỉ dùng khi người dùng bảo.

**Planner không viết code.** Planner chỉ lên kế hoạch và điều phối; mọi thứ có code, kể cả mẫu thử, hiệu ứng, CSS, script, là việc của worker. Hook `lib/planner-guard.py` (khai trong `templates/planner-settings.json`) chỉ cho planner ghi ở `plans/`, `state/shots/`, `logs/`, bộ nhớ của Claude và thư mục tạm (ghi vào repo hay worktree đều bị chặn, kể cả một file .txt trống), và ở mọi chỗ chặn ghi file code, áp bản vá, chạy script hay công cụ dựng trang, tự gọi Codex hoặc `claude -p`, gửi code qua tin nhắn; `ahq add/update/answer/reject` chạy từ planner từ chối nội dung có bản vá hoặc quá 12 dòng code. Hook chặn việc vô ý làm thay worker, không phải hàng rào bảo mật.

### Worker Codex
Task có model `codex` được làm bằng Codex CLI trên máy (`codex exec`) thay cho Claude, dùng model và tài khoản trong `~/.codex/config.toml`. Model `codex/<slug>` chạy một model Codex cụ thể (vd `codex/gpt-6.2-astra`). 

**Công tắc Claude / Codex** (dự phòng khi sắp hết quota Claude): `WORKER_PROVIDER` trong `config.env`, đổi ở Cài đặt của app ("Worker chạy bằng"), bằng `ahq provider codex|claude`, hoặc bảo planner "dùng codex" / "quay lại claude". Planner luôn chọn haiku/sonnet/opus theo độ khó; khi công tắc là `codex`, worker đổi lúc khởi động:

| Task | Chạy bằng | Điểm coding BenchLM (Claude → Codex) | Mức suy luận |
|---|---|---|---|
| haiku | gpt luna mới nhất (gpt-6-luna) | 68,6 → 61,6 | tăng một nấc |
| sonnet | gpt sol mới nhất (gpt-6.2-sol) | 86,3 → 81,0 | tăng một nấc |
| opus | gpt astra mới nhất (gpt-6.2-astra) | 88,1 → 88,6 | giữ nguyên |

Model Codex kém hơn model Claude tương ứng thì được suy luận thêm một nấc. Công tắc áp cho mọi task chạy từ lúc đổi, kể cả task đang chờ; task đang dở chuyển sang chạy mới bằng bên kia. Board vẫn ghi model gốc (sonnet...), model thật nằm ở `run_model`. Task ghi rõ `codex/<slug>` thì luôn chạy đúng model đó. Bảng ghép nằm ở hàm `codex_map` trong `lib/common.sh`.

Mức suy luận (effort): low, medium, high, xhigh, max; một số model Codex có thêm ultra. Model không hỗ trợ mức đã chọn thì worker dùng mức cao nhất model hỗ trợ (Claude: ultra thành max; vd gpt-5.5: max thành xhigh).

`ahq models` in model trên máy: danh sách model Codex (`codex debug models`, mỗi dòng luna/sol/astra/terra chỉ giữ bản mới nhất) kèm mô tả và mức suy luận mỗi model, model Codex mặc định, và alias Claude trỏ tới model nào (haiku/sonnet/opus → claude-…; dò bằng một lần gọi Claude rất ngắn ở chế độ `--bare` khi `--refresh` hoặc khi chưa biết, và cập nhật sau mỗi lần chạy worker). Dispatcher gửi danh sách này lên board mỗi 6 giờ (`ahq models --sync`), để web và app hiện tên model thật (Sonnet 5.5, codex · GPT-6.2-Sol) và cho chọn model Codex. Mỗi lần chạy, worker ghi model thật đã dùng vào `run_model` của task.

Quy trình giống worker Claude: worktree riêng, `ahq finish` / `ahq ask` / `ahq fail`, tự ghép vào epic, được trả lời thì chạy tiếp (`codex exec resume`). Khác:
- Codex chạy trong sandbox `workspace-write`: chỉ ghi được trong worktree của task, `state/` và `logs/`; có mạng vì lệnh ahq gọi board. Sandbox luôn khóa thư mục `.git`, nên Codex không tự commit: Codex sửa file rồi `ahq finish`, worker-run.sh commit giúp.
- Ghép epic bị conflict: worker-run.sh merge epic mới nhất vào nhánh task (thay cho rebase), Codex sửa các file conflict, script commit merge rồi ghép lại.
- Codex không nhắn planner được. Khi task Codex chờ trả lời, worker-run.sh gõ câu hỏi vào cửa sổ planner, có ghi rõ là tin tự động.
- Danh sách chặn lệnh của worker Claude (`templates/worker-settings.json`) không áp cho Codex; sandbox thay vai trò đó.
- Không giới hạn số lượt (WORKER_MAX_TURNS). Chi phí ghi $0 vì Codex tính theo gói.
- Máy có nhiều bản codex (Homebrew, nvm) thì worker chọn bản mới nhất; đặt `CODEX_BIN` trong config.env để chỉ định.

### Trường của task trên board
`key` (mã task), name, project, status, epic, area, spec, blocked_by, model, effort, autonomy, question, answer, session_id, branch, pr, attempts, turns, cost_usd, escalated, source_url (link trang gốc của task import từ bản cũ), run_model (model thật lần chạy gần nhất).
cost_usd là chi phí quy đổi theo giá API do Claude Code báo, dùng để so sánh độ nặng giữa các task. Claude Code báo chi phí cộng dồn của cả phiên, nên khi task chạy tiếp (resume) worker chỉ cộng phần tăng thêm (trước 08/12/2026, số của task chạy nhiều lần bị cộng trùng). Mỗi thay đổi được ghi vào lịch sử task (ai làm: planner, worker, dispatcher, web).

### Cấu trúc thư mục
```
agent-hq/
├── bin/ahq                    lệnh quản lý task
├── lib/common.sh             hàm dùng chung (board API, dự án, báo tin)
├── lib/os.sh                 chỗ khác nhau giữa macOS và Linux (tác vụ nền, giữ máy thức, date, sed)
├── lib/open-url.sh           Windows: mở trang đăng nhập từ WSL bằng trình duyệt của Windows
├── lib/tools.sh              kiểm tra và cài công cụ, đăng nhập
├── lib/board-local.sh        chạy board ngay trên máy
├── lib/planner-events.py     báo mọi sự kiện vào khung chat planner, phát hiện đứng việc
├── skills/                   6 skill (setup.sh copy vào ~/.claude/skills)
├── templates/                quyền planner/worker, mẫu kế hoạch
├── plans/<dự án>.md          kế hoạch và quyết định của từng dự án (hoặc nhóm: plans/<nhóm>.md)
├── dispatcher.sh  worker-run.sh  planner-loop.sh  start.sh  stop.sh
├── setup.sh  uninstall.sh
├── app/                      app Agent HQ (Electron), mang theo các file trên và board
├── board/                    board: API + web kanban
├── docs/                     hình trong README (.png) và file nguồn để sửa hình (.html)
├── scripts/                  lệnh cài app và lệnh dựng board trên server
├── config.env  projects.conf (tạo khi cài)  groups.conf (nhóm dự án, tùy chọn)
└── logs/  state/  worktrees/ (tạo khi chạy)
```

### Bản chạy từ mã nguồn
Dành cho người muốn sửa agent-hq. Clone repo vào `~/agent-hq`, app thấy thư mục có `.git` thì dùng thẳng và không bao giờ ghi đè; cập nhật bằng `git pull`.
1. `brew install tmux gh jq`, đăng nhập `gh auth login` và Claude Code.
2. `./setup.sh`: lần đầu tạo `config.env`, `projects.conf` và báo còn thiếu gì. Chạy lại được bất cứ lúc nào.
3. Điền `AHQ_URL`, `AHQ_TOKEN` trong `config.env` (board: xem [board/README.md](board/README.md)), thêm dự án vào `projects.conf`: `tên|đường dẫn repo|nhánh chính|lệnh test`.
4. Chạy lại `./setup.sh`, rồi thêm `export PATH="$HOME/agent-hq/bin:$PATH"` vào `~/.zshrc`.
5. App: `cd app && npm ci && npm start`. Đóng gói: `npm run dist`.
