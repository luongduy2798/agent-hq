# agent-hq-board

Bảng task cho [agent-hq](../agent-hq), thay cho Notion. Đây là một Node service duy nhất, gồm:

- **REST API** cho `ahq`, dispatcher và worker (xác thực bằng Bearer token).
- **Web kanban**: xem, tạo, sửa, kéo thả task, trả lời câu hỏi của worker. Dùng được trên điện thoại.
- **Import từ Notion**: kéo task của bạn từ database Notion của team về cột Backlog.

Dữ liệu lưu trong SQLite (`node:sqlite`). Production chạy bằng Docker Compose. Môi trường phát triển chạy bằng Node 24.16 trở lên.

## Ubuntu / Docker

`https://ahq.chillix.me` dùng Cloudflare DNS ở chế độ **DNS only**. Router chuyển TCP 80/443 tới Nginx Proxy Manager (NPM). NPM kết thúc TLS và chuyển HTTP tới `agent-hq-board:8790` qua Docker network `chillix-proxy`. Cổng 8790 chỉ dùng bên trong Docker. Các bước Docker build dùng DNS của Ubuntu qua `build.network: host`.

### Cài mới

Trên Ubuntu cần có Docker Engine, Compose v2, Git, Make, và NPM đã tham gia network `chillix-proxy`. Sau khi clone repo, chạy trong thư mục dự án:

```sh
docker network inspect chillix-proxy --format '{{.Name}}'
make setup
docker inspect --format '{{(index .NetworkSettings.Networks "chillix-proxy").IPAddress}}' nginx-proxy-manager
```

`make setup` hỏi mật khẩu admin, rồi tạo `.env` với quyền `0600`, gồm:

- `APP_ORIGIN=https://ahq.chillix.me`
- hash mật khẩu
- `SESSION_SECRET`
- `API_TOKEN`

Nếu `.env` đã có thì lệnh giữ nguyên file. Tiếp theo:

- Điền IP container NPM vừa in ra vào `TRUSTED_PROXY_IP`. NPM phải ghi đè `X-Real-IP` bằng `$remote_addr`. App chỉ tin header này khi IP socket khớp IP của NPM, và dùng nó để giới hạn số lần đăng nhập.
- Muốn dùng Import Notion thì điền thêm `NOTION_TOKEN`.

```sh
docker compose config --quiet
make up
docker exec nginx-proxy-manager curl -fsS http://agent-hq-board:8790/healthz
```

Lệnh cuối phải trả về `{"ok":true}`. Sau đó:

1. Trong NPM, thêm **Proxy Host** cho `ahq.chillix.me`: scheme `http`, hostname `agent-hq-board`, port `8790`.
2. Trên Cloudflare DNS, tạo CNAME `ahq` trỏ tới `ssh.chillix.me`, **DNS only**, TTL Auto.
3. Trong NPM, cấp chứng chỉ Let's Encrypt cho `ahq.chillix.me`, rồi bật **Force SSL**.

Kiểm tra từ ngoài mạng nhà:

```sh
dig +short ahq.chillix.me CNAME
curl -4fsS https://ahq.chillix.me/healthz
```

### Nối agent-hq vào board

Trên máy chạy agent-hq, điền vào `~/agent-hq/config.env`:

```sh
AHQ_URL="https://ahq.chillix.me"
AHQ_TOKEN="<giá trị API_TOKEN trong .env của board>"
```

Rồi chạy `./install.sh` trong agent-hq. Lệnh này kiểm tra kết nối và đồng bộ danh sách dự án lên board.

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
| POST               | `/api/import/notion`                 | `{database, project?, people_prop?, person_email?, spec_prop?, filter?}`                                                                         |

Trạng thái: `Backlog`, `Waiting`, `Ready`, `In progress`, `Needs approval`, `Resume`, `Review`, `Done`, `Failed`, `Cancelled`. Dispatcher không động tới Backlog. Planner chuyển task từ Backlog thành task có spec rồi đặt Ready hoặc Waiting.

## Import từ Notion

1. Tạo internal integration tại notion.so/profile/integrations, rồi điền secret vào `NOTION_TOKEN` trong `.env` của board.
2. Ở database Notion của team, vào `•••` > **Connections** và thêm integration đó.
3. Trên web, bấm **Import Notion** và điền:
   - link database
   - dự án
   - tùy chọn: tên cột người phụ trách (kiểu People) và email của bạn, để chỉ lấy task của bạn
   - tùy chọn: cột chứa mô tả

Cũng có thể dùng lệnh `ahq import-notion --db <link> --people-prop Assignee --person-email you@x.com`.

Cách import hoạt động:

- Tên task lấy từ cột title. Spec gồm cột mô tả, nội dung trang (chuyển thành markdown) và link về trang gốc.
- Task mới vào Backlog. Import lại sẽ cập nhật những task còn ở Backlog, task đã vào luồng thì giữ nguyên.
- Mỗi lần import lấy tối đa 200 trang.
