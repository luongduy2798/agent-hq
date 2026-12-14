#!/usr/bin/env python3
"""Hook PreToolUse (Bash) của worker Claude: chặn lệnh cài, gỡ gói ghi vào node_modules.

node_modules của worktree thường là liên kết CHỈ ĐỌC tới repo chính, nên install/ci/add/uninstall
sẽ ghi đè vào repo chính. Riêng bản chỉ sửa file lock thì được phép:
  npm install|uninstall|update ... --package-lock-only
  pnpm add|install|remove|update ... --lockfile-only
  yarn add|remove|up ... --mode update-lockfile   (yarn 2+)
Chặn: thoát mã 2, lời nhắn ở stderr được đưa lại cho worker.
"""
import json
import re
import shlex
import sys

TOOLS = {"npm", "pnpm", "yarn"}
# Tùy chọn đứng trước lệnh con và nhận một giá trị riêng (vd npm --userconfig ~/.npmrc install)
VALUED = {"--userconfig", "--prefix", "--registry", "--cache", "-C", "--dir", "--cwd", "--filter", "-F"}
WRITES = {
    "npm": {"install", "i", "in", "ins", "inst", "insta", "instal", "isnt", "isnta", "isntal", "add",
            "ci", "clean-install", "install-clean", "ic", "uninstall", "un", "unlink", "remove", "rm", "r",
            "update", "up", "upgrade", "udpate", "dedupe", "ddp", "prune", "rebuild", "rb", "link", "ln",
            "install-test", "it", "install-ci-test", "cit"},
    "pnpm": {"install", "i", "add", "remove", "rm", "uninstall", "un", "update", "up", "upgrade",
             "prune", "rebuild", "rb", "link", "ln", "unlink", "dedupe", "import"},
    "yarn": {"install", "add", "remove", "upgrade", "up", "link", "unlink", "dedupe", "import"},
}
# Lệnh con luôn ghi node_modules, không có bản chỉ sửa file lock
ALWAYS = {"npm": {"ci", "clean-install", "install-clean", "ic", "install-test", "it", "install-ci-test",
                  "cit", "rebuild", "rb", "link", "ln", "unlink", "prune"},
          "pnpm": {"rebuild", "rb", "link", "ln", "unlink", "prune", "import"},
          "yarn": {"link", "unlink", "import"}}


def lock_only(tool, args):
    joined = " ".join(args)
    if tool == "npm":
        return re.search(r"(^| )--package-lock-only(=true)?( |$)", joined) is not None
    if tool == "pnpm":
        return re.search(r"(^| )--lockfile-only(=true)?( |$)", joined) is not None
    return re.search(r"(^| )--mode(=| )update-lockfile( |$)", joined) is not None


def check(segment):
    try:
        words = shlex.split(segment, comments=True)
    except ValueError:
        words = segment.split()
    # Bỏ gán biến đầu lệnh (FOO=1 npm ...) và tiền tố thường gặp
    while words and (re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", words[0]) or words[0] in {"env", "command", "exec", "sudo", "time", "nice"}):
        words = words[1:]
    if not words:
        return None
    tool = words[0].rsplit("/", 1)[-1]
    if tool not in TOOLS:
        return None
    rest = words[1:]
    sub, i = None, 0
    while i < len(rest):
        w = rest[i]
        if w in VALUED:
            i += 2
            continue
        if w.startswith("-"):
            i += 1
            continue
        sub = w
        break
    if sub is None:
        # yarn không có lệnh con = yarn install
        return f"{tool}" if tool == "yarn" else None
    if sub not in WRITES[tool]:
        return None
    if sub in ALWAYS[tool] or not lock_only(tool, rest[i + 1:] + rest[:i]):
        return f"{tool} {sub}"
    return None


def main():
    try:
        data = json.load(sys.stdin)
    except Exception:
        return 0
    cmd = (data.get("tool_input") or {}).get("command") or ""
    for seg in re.split(r"&&|\|\||;|\||\n|\$\(|`|\(|\)", cmd):
        bad = check(seg.strip())
        if bad:
            print(
                f"Chặn '{bad}': node_modules của worktree là liên kết chỉ đọc tới repo chính, lệnh này sẽ ghi vào đó. "
                "Thêm, gỡ, nâng gói thì chỉ sửa file lock: npm install --package-lock-only <gói> "
                "(pnpm: --lockfile-only). Lệnh đó không cài vào node_modules, nên lint/test/build cần gói mới "
                "sẽ chưa chạy được: ghi rõ trong tóm tắt. Cần cài thật thì dừng lại và hỏi (ahq ask).",
                file=sys.stderr,
            )
            return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
