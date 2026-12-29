# agent-hq-board

Bảng task cho [agent-hq](../README.md). Đây là một Node service duy nhất, gồm:

- **REST API** cho `ahq`, dispatcher và worker (xác thực bằng Bearer token).
- **Web kanban**: xem, tạo, sửa, kéo thả task, trả lời câu hỏi của worker. Dùng được trên điện thoại.

Dữ liệu lưu trong SQLite (`node:sqlite`). Production chạy bằng Docker Compose. Môi trường phát triển chạy bằng Node 24.16 trở lên.

## Trên server, không cần clone repo

```sh
curl -fsSL https://github.com/luongduy2798/agent-hq/releases/latest/download/install-board.sh | sh
```

Cần Docker và một tên miền đã trỏ về server. Lệnh hỏi tên miền, mật khẩu, tự cài HTTPS (hoặc bỏ qua nếu đã có Nginx) và in **mã kết nối** để dán vào app. Chạy lại lệnh để cập nhật. Mọi thứ nằm ở `~/agent-hq-board-server`.

## Trên server, từ mã nguồn

Cần Docker Engine, Compose v2, Git, Make. Trong thư mục `board/`:

```sh
make setup     # hỏi địa chỉ board và mật khẩu admin, tạo .env (quyền 0600)
make up
```

Nếu `.env` đã có thì lệnh giữ nguyên file. Board nghe cổng 8790 trong Docker, HTTPS do proxy của bạn lo. Nối board vào mạng của proxy bằng file `compose.override.yaml` (chỉ nằm trên server, không đưa lên git), ví dụ mạng tên `my-proxy`:

```yaml
services:
  agent-hq-board:
    networks: [default, my-proxy]
networks:
  my-proxy:
    external: true
```

Proxy trỏ tới `http://agent-hq-board:8790` và phải ghi đè header `X-Real-IP` bằng địa chỉ người dùng. Điền tên container của proxy vào `TRUSTED_PROXY_HOST` (hoặc IP vào `TRUSTED_PROXY_IP`) trong `.env`: board chỉ tin header đó khi nó đến từ proxy, và dùng nó để giới hạn số lần đăng nhập sai.

### Nối agent-hq vào board

Trong app: Cài đặt, mục Board, **Trên server**, rồi nhập địa chỉ và `API_TOKEN` trong `.env`. Không dùng app thì điền `AHQ_URL`, `AHQ_TOKEN` vào `config.env` của agent-hq rồi chạy `./setup.sh`.

### Cập nhật và vận hành

- `make pull`: cập nhật Git bằng `--ff-only` rồi gọi `make upgrade`.
- `make up`, `make run`, `make upgrade`: build app và chờ healthcheck.
- `make ps`: xem trạng thái. `make logs`: xem log.
- `make restart`: khởi động lại. `make down`: dừng stack.

Dữ liệu nằm trong volume `agent-hq-board-data`. Log Docker xoay vòng ở 10 MB mỗi file, giữ tối đa 3 file.

### Sao lưu SQLite

```sh
backup_dir=$(mktemp -d "$HOME/agent-hq-board-backup.XXXXXXXX")
cp .env "$backup_dir/.env"
docker compose exec agent-hq-board node --input-type=module -e 'import { DatabaseSync, backup } from "node:sqlite"; const db = new DatabaseSync("/data/agent-hq-board.sqlite"); try { await backup(db, "/data/agent-hq-board.backup.sqlite"); } finally { db.close(); }'
docker compose cp agent-hq-board:/data/agent-hq-board.backup.sqlite "$backup_dir/agent-hq-board.sqlite"
```

### Đổi mật khẩu hoặc token

- **Mật khẩu:** chạy `npm run setup` ở một thư mục khác để lấy hash mới. Thay `ADMIN_PASSWORD_HASH` trong `.env`, rồi chạy `docker compose up -d`.
- **Đăng xuất mọi phiên:** đổi `SESSION_SECRET`.
- **Đổi API token:** sửa `API_TOKEN` trong `.env` của board và `AHQ_TOKEN` trong `config.env` của agent-hq cùng lúc.

## Local development

```sh
npm install
npm run setup     # tạo .env với APP_ORIGIN=http://127.0.0.1:8790
npm run dev       # build web rồi chạy server ở http://127.0.0.1:8790
npm test
```

## API

Mọi request `/api/*` cần một trong hai cách xác thực:

- **Agent:** header `Authorization: Bearer $API_TOKEN`. Header `X-AHQ-Actor` (planner, worker, dispatcher…) được ghi vào lịch sử task.
- **Trình duyệt:** cookie phiên, kèm CSRF và kiểm tra Origin.

| Method             | Path                                 | Ghi chú                                                                                                                                          |
| ------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET                | `/healthz`                           | không cần xác thực                                                                                                                               |
| GET, PUT           | `/api/projects`                      | PUT `{"names":[...]}` thêm dự án                                                                                                                 |
| GET                | `/api/tasks?status=&project=&open=1` | mỗi task kèm `key`, `blocked_by`, `deps_done`                                                                                                    |
| POST               | `/api/tasks`                         | `{name, project, spec, status?, blocked_by?, model?, effort?, autonomy?, epic?, area?}`. Có `blocked_by` thì mặc định Waiting, không thì Backlog |
| GET, PATCH, DELETE | `/api/tasks/:id`                     | id là `42` hoặc `T-42`. PATCH nhận `expect_status`, trả 409 nếu trạng thái đã đổi                                                                |
| POST               | `/api/tasks/:id/run`                 | `{cost, turns}`: cộng dồn chi phí, số lượt và số lần chạy                                                                                        |
| GET                | `/api/tasks/:id/events`              | lịch sử thay đổi                                                                                                                                 |

Trạng thái: `Backlog`, `Waiting`, `Ready`, `In progress`, `Needs approval`, `Resume`, `Review`, `Done`, `Failed`, `Cancelled`. Dispatcher không động tới Backlog. Planner chuyển task từ Backlog thành task có spec rồi đặt Ready hoặc Waiting.

Model: `haiku`, `sonnet`, `opus`, `codex`, `codex/<model>`. Mọi thẻ là việc của một worker; việc đang chờ người dùng thì để Backlog. Tạo hay đổi sang `planner` trả lỗi 400 `planner_model_removed` (thẻ `planner` cũ vẫn đọc và đóng được).

## Task từ Notion của team

Board không import Notion. Task trên Notion không có phụ thuộc, spec hay model theo cấu trúc của agent-hq. Planner đọc task của bạn qua Notion MCP (connector Notion trong Claude Code), tự chia việc, đặt phụ thuộc và model, rồi tạo task bằng `ahq add` (link trang Notion ghi trong spec).
