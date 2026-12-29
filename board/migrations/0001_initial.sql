PRAGMA foreign_keys = ON;
CREATE TABLE projects (name TEXT PRIMARY KEY, created_at TEXT NOT NULL);
CREATE TABLE tasks (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 project TEXT NOT NULL DEFAULT '',
 name TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'Backlog' CHECK(status IN ('Backlog','Waiting','Ready','In progress','Needs approval','Resume','Review','Done','Failed','Cancelled')),
 epic TEXT NOT NULL DEFAULT '', area TEXT NOT NULL DEFAULT '', spec TEXT NOT NULL DEFAULT '',
 model TEXT NOT NULL DEFAULT '' CHECK(model IN ('','haiku','sonnet','opus')),
 effort TEXT NOT NULL DEFAULT '' CHECK(effort IN ('','low','medium','high','max')),
 autonomy TEXT NOT NULL DEFAULT 'Auto' CHECK(autonomy IN ('Auto','Ask first')),
 question TEXT NOT NULL DEFAULT '', question_at TEXT, answer TEXT NOT NULL DEFAULT '',
 session_id TEXT NOT NULL DEFAULT '', branch TEXT NOT NULL DEFAULT '', pr TEXT NOT NULL DEFAULT '',
 attempts INTEGER NOT NULL DEFAULT 0, turns INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
 escalated INTEGER NOT NULL DEFAULT 0, source_url TEXT UNIQUE,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX tasks_status ON tasks(status, id);
CREATE INDEX tasks_project ON tasks(project, status);
CREATE TABLE task_deps (
 task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 blocked_by_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 PRIMARY KEY (task_id, blocked_by_id),
 CHECK (task_id <> blocked_by_id)
);
CREATE INDEX task_deps_blocker ON task_deps(blocked_by_id);
CREATE TABLE task_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 at TEXT NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX task_events_task ON task_events(task_id, id);
CREATE TABLE sessions (id TEXT PRIMARY KEY, csrf TEXT NOT NULL, expires_at TEXT NOT NULL);
CREATE TABLE login_limits (id TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires_at TEXT NOT NULL);
