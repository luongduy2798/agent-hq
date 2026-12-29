---
name: ahq-setup
description: Cài đặt, kiểm tra hoặc sửa hệ thống agent-hq (công cụ, config, board, Telegram, tác vụ nền, thêm dự án). Dùng khi người dùng muốn cài agent-hq, thêm dự án mới, hoặc hệ thống không chạy.
argument-hint: [install | add-project | check]
---

# Cài đặt và kiểm tra agent-hq

Thư mục hệ thống gọi là HQ: `~/agent-hq` nếu là bản clone từ GitHub, còn cài bằng app thì là `~/.agent-hq`. Làm từng bước, kiểm tra trước khi làm. Bước nào cần người dùng cung cấp (token, link) thì hỏi đúng thứ đó. Token không in ra màn hình, không ghi vào log.

## install (mặc định)
1. **Công cụ và tài khoản:** `lib/tools.sh check` in từng dòng `tên|1 hoặc 0|chi tiết`. Thiếu thì hướng dẫn người dùng tự chạy `lib/tools.sh install`, `lib/tools.sh login-claude`, `lib/tools.sh login-github` (lệnh tương tác), hoặc bấm nút ở mục Công cụ và tài khoản trong app.
2. **Dự án:** chưa có `projects.conf` thì copy từ `projects.example.conf`. Hỏi người dùng tên, đường dẫn repo, nhánh chính, lệnh test của từng dự án, rồi ghi vào file. Kiểm tra mỗi đường dẫn là git repo và có remote origin trên GitHub. Repo nằm trong Documents, Desktop hoặc Downloads thì cảnh báo nên chuyển ra `~/Projects`.
3. **Config:** chưa có `config.env` thì copy từ `config.example.env`.
4. **Board:** bảng task là một service riêng (`board/README.md`). Có app thì hướng dẫn chọn trong Cài đặt, mục Board: **Trên máy này** (app tự chạy) hoặc **Trên server** (dán mã kết nối), rồi bỏ qua các ý dưới. Không có app:
   - Hỏi người dùng địa chỉ board, rồi ghi vào `AHQ_URL`.
   - Nhờ người dùng lấy giá trị `API_TOKEN` trong `.env` của board và ghi vào `AHQ_TOKEN` (không in token ra màn hình).
   - Kiểm tra: `curl -fsS "$AHQ_URL/healthz"` phải trả `{"ok":true}`.
   - Board chưa chạy thì hướng dẫn theo `board/README.md`.
5. **Telegram:**
   - Hướng dẫn tạo bot với @BotFather, nhận token và ghi vào `TELEGRAM_BOT_TOKEN`.
   - Bảo người dùng nhắn bot một câu, rồi chạy `./notify.sh --chat-id` và ghi `TELEGRAM_CHAT_ID`.
   - Gửi thử bằng `./notify.sh "agent-hq: thử thông báo"`.
6. **Cài đặt:** `./setup.sh`. Đọc output, có lỗi thì sửa rồi chạy lại.
7. **Kiểm tra:**
   - `tmux -L ahq-planner ls` phải có phiên `planner`, `tmux -L ahq-workers ls` có phiên `workers` (hai tmux server riêng).
   - macOS: `launchctl list | grep com.agenthq` phải có `dispatcher` và `start`. Linux: `systemctl --user list-units "agenthq*"`.
   - Chạy thử `./dispatcher.sh`, rồi xem `logs/agent-hq.log`.
8. Nhắc người dùng:
   - bật System Settings > Energy > Prevent automatic sleeping when the display is off
   - `tmux -L ahq-planner attach -t planner` để vào planner (chấp nhận tin tưởng thư mục nếu được hỏi)
   - thêm `export PATH="$HOME/agent-hq/bin:$PATH"` vào `~/.zshrc`

## add-project
Thêm dòng vào `projects.conf` (kiểm tra repo như bước 2), chạy `./setup.sh` để cập nhật, rồi `./start.sh` để mở planner cho dự án mới.

## add-group
Nhiều repo riêng cần một planner chung (ví dụ app và server làm chung tính năng): mỗi repo vẫn là một dự án trong `projects.conf`. Thêm dòng `tên-nhóm|dự-án-a,dự-án-b` vào `groups.conf` (mẫu: `groups.example.conf`), rồi chạy `ahq planners`: đóng cửa sổ planner riêng của các dự án đó và mở `planner:<tên-nhóm>`. Hoặc dùng mục "Nhóm dự án" trong tab Cài đặt của app. Quy tắc: tên nhóm khác tên mọi dự án, ít nhất 2 dự án, mỗi dự án thuộc tối đa một nhóm. `ahq groups` báo dòng nào sai.

## check
Chạy các kiểm tra ở bước 1 và 7, xem `logs/agent-hq.log`, `logs/launchd-*.log`, và `logs/*.err` mới nhất. Báo người dùng lỗi kèm cách sửa.
