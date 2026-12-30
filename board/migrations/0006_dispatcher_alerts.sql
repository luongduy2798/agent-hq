-- Việc cần người dùng mà planner không tự báo được (Claude hết đăng nhập, planner đứng): mảng JSON các câu, hiện thành dải đỏ.
ALTER TABLE dispatcher_runs ADD COLUMN alerts TEXT NOT NULL DEFAULT '[]';
