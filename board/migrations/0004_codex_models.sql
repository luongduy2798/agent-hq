-- Model 'codex/<model>' (worker Codex chạy model cụ thể), mức suy luận xhigh/ultra, cột run_model (model thật
-- worker đã chạy, vd claude-sonnet-5-5) và bảng settings lưu danh sách model của máy Mac.
-- SQLite không sửa được CHECK nên dựng lại bảng tasks (cách làm giống 0003).
-- Migration chạy trong một transaction, không tắt được foreign_keys: DROP TABLE tasks sẽ xóa dây chuyền
-- task_deps và task_events, nên sao lưu hai bảng đó rồi chép lại.
CREATE TABLE tasks_new (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 project TEXT NOT NULL DEFAULT '',
 name TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'Backlog' CHECK(status IN ('Backlog','Waiting','Ready','In progress','Needs approval','Resume','Review','Done','Failed','Cancelled')),
 epic TEXT NOT NULL DEFAULT '', area TEXT NOT NULL DEFAULT '', spec TEXT NOT NULL DEFAULT '',
 model TEXT NOT NULL DEFAULT '' CHECK(model IN ('','haiku','sonnet','opus','codex') OR (model GLOB 'codex/?*' AND length(model) <= 70)),
 effort TEXT NOT NULL DEFAULT '' CHECK(effort IN ('','low','medium','high','xhigh','max','ultra')),
 autonomy TEXT NOT NULL DEFAULT 'Auto' CHECK(autonomy IN ('Auto','Ask first')),
 question TEXT NOT NULL DEFAULT '', question_at TEXT, answer TEXT NOT NULL DEFAULT '',
 session_id TEXT NOT NULL DEFAULT '', branch TEXT NOT NULL DEFAULT '', pr TEXT NOT NULL DEFAULT '',
 attempts INTEGER NOT NULL DEFAULT 0, turns INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
 escalated INTEGER NOT NULL DEFAULT 0, source_url TEXT UNIQUE, run_model TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
INSERT INTO tasks_new (id, project, name, status, epic, area, spec, model, effort, autonomy, question, question_at,
 answer, session_id, branch, pr, attempts, turns, cost_usd, escalated, source_url, created_at, updated_at)
 SELECT id, project, name, status, epic, area, spec, model, effort, autonomy, question, question_at,
 answer, session_id, branch, pr, attempts, turns, cost_usd, escalated, source_url, created_at, updated_at FROM tasks;
CREATE TEMP TABLE keep_deps AS SELECT * FROM task_deps;
CREATE TEMP TABLE keep_events AS SELECT * FROM task_events;
DROP TABLE tasks;
ALTER TABLE tasks_new RENAME TO tasks;
CREATE INDEX tasks_status ON tasks(status, id);
CREATE INDEX tasks_project ON tasks(project, status);
INSERT INTO task_deps SELECT * FROM keep_deps;
INSERT INTO task_events SELECT * FROM keep_events;
DROP TABLE keep_deps;
DROP TABLE keep_events;
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)
