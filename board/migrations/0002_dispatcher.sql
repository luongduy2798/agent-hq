-- Mỗi lần dispatcher (chạy trên máy Mac) bắt đầu một lượt, nó báo lên đây để dashboard hiện lượt tới.
CREATE TABLE dispatcher_runs (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 at TEXT NOT NULL,
 trigger TEXT NOT NULL CHECK(trigger IN ('schedule','kick','app','manual')),
 interval_sec INTEGER NOT NULL,
 paused INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX dispatcher_runs_trigger ON dispatcher_runs(trigger, id);
