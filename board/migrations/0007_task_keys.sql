-- Mã ngắn của task (RED-1): tiền tố của planner + số đếm riêng của tiền tố đó. Task có trước bản này để trống, vẫn đọc là T-<id>.
ALTER TABLE tasks ADD COLUMN key TEXT;
CREATE UNIQUE INDEX tasks_key ON tasks(key) WHERE key IS NOT NULL;
-- Tiền tố đã cấp không cấp lại cho planner khác. owner: tên nhóm, hoặc tên dự án không thuộc nhóm nào.
CREATE TABLE prefixes (
 prefix TEXT PRIMARY KEY,
 owner TEXT NOT NULL,
 current INTEGER NOT NULL DEFAULT 1,
 next INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX prefixes_owner ON prefixes(owner) WHERE current = 1;
