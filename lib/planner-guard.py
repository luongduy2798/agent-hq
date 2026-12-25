#!/usr/bin/env python3
"""Hook PreToolUse (Bash, Edit, Write, NotebookEdit, SendMessage) của planner: chặn planner tự viết code.

Planner chỉ lên kế hoạch và điều phối: đọc code, viết spec, giao task, xem kết quả. Code (kể cả mẫu thử, hiệu ứng,
CSS, bản vá, script) do worker viết. Được ghi: .md, .txt, .json, .csv, ảnh, và trang .html chỉ có chữ và hình
(artifact để người dùng duyệt), không có <script>, <canvas>.
Chặn: thoát mã 2, lời nhắn ở stderr được đưa lại cho planner.

planner-guard.py text < nội_dung: xét chữ planner gửi cho worker (spec, trả lời, góp ý; bin/ahq gọi).
"""
import json
import re
import sys

EXT = (r"(?:tsx?|jsx?|mjs|cjs|mts|cts|s?css|sass|less|vue|svelte|frag|vert|glsl|wgsl|go|py|rb|php|rs|java|kts?|swift|dart|"
       r"mm?|cc?|cpp|hh?|hpp|cs|sql|sh|bash|zsh|pl|lua|diff|patch|svg|ipynb)")
CODE = re.compile(r"\.%s$" % EXT, re.I)
HTML = re.compile(r"\.html?$", re.I)
ACTIVE = re.compile(r"<\s*(?:script|canvas)\b", re.I)
HEREDOC = re.compile(r"<<-?\s*(?:'([^'\n]+)'|\"([^\"\n]+)\"|\\?([A-Za-z_][\w]*))")
INTERP = re.compile(r"(?:^|[\s;&|(/])(?:python[\d.]*|node|deno|bun|perl|ruby|php|osascript|bash|sh|zsh)\b")
# Đường dẫn file code đứng riêng trong nháy (không phải tên file nhắc tới giữa một câu)
CODE_LIT = re.compile(r"""(['"])([^'"\s]*\.%s)\1""" % EXT, re.I)
# Đích ghi viết thẳng: open('x', 'w'), Path('x').write_text(, writeFileSync('x'
LIT_TARGET = re.compile(r"""(?:open\(\s*[rbf]*['"]([^'"\n]+)['"]\s*,\s*(?:mode\s*=\s*)?['"][wax]|"""
                        r"""Path\(\s*[rf]*['"]([^'"\n]+)['"]\s*\)\.write_(?:text|bytes)\(|"""
                        r"""(?:write|append)File(?:Sync)?\(\s*['"`]([^'"`\n]+)['"`])""")
WRITES = re.compile(r"""open\([^)\n]*,\s*(?:mode\s*=\s*)?['"][wax]|write_text\(|write_bytes\(|writeFile(?:Sync)?\(|"""
                    r"""appendFile(?:Sync)?\(|createWriteStream\(|copyfile\(|shutil\.copy|os\.replace\(""")
# Công cụ đóng gói, trình duyệt chạy ngầm: dựng trang để tự vẽ thử
RIG = re.compile(r"^(?:(?:env|time|nohup|exec|npx|bunx|pnpx|\w+=\S*)\s+(?:-\S+\s+)*)*(?:\S*/)?"
                 r"(esbuild|vite|webpack|rollup|parcel|playwright|chrome-headless-shell|headless_shell)(?=\s|$)")
# Gọi model khác làm hộ (Codex, Astra, claude -p): cũng là việc giao qua task cho worker
MODEL_RUN = re.compile(r"(?:^|\s|/)(?:astra\.sh(?=\s|$)|codex\s+(?:-\S+\s+)*(?:exec|e)\b|claude\s+(?:\S+\s+)*(?:-p|--print)\b)")
# Chạy file script (bash x.sh, node x.mjs, ./x.sh), trừ script của chính agent-hq
RUN_FILE = re.compile(r"(?:^|\s|/)(?:python[\d.]*|node|deno|bun|perl|ruby|php|bash|sh|zsh|source)\s+(?:-\S+\s+)*(\S+\.%s)(?=\s|$)" % EXT, re.I)
RUN_SELF = re.compile(r"^(?:(?:\w+=\S*|nohup|exec|env|time)\s+)*(?:\.{1,2}|~|\$\w+|\$\{\w+\})?/\S*\.(?:sh|py|mjs|pl|rb)(?=\s|$)", re.I)
OWN = re.compile(r"(?:^|/)agent-hq/(?:lib/|bin/|[\w-]+\.sh$)|^\$\{?HQ\}?/")
READERS = re.compile(r"^(?:git|grep|egrep|rg|cat|sed|ls|find|head|tail|wc|awk|diff|echo|printf|ahq|gh|jq|stat|file|less|ps|pgrep|tmux|cd|cp|mv|rm|mkdir)\b")
PATCH = re.compile(r"\bgit apply\b|[\w/-]\.(?:diff|patch)\b")
CODE_LINE = re.compile(r"^\s*(?!//|#|-\s|\*\s|\d+\.\s).*(?:;|\{|=>|\)\s*,?)\s*$|^\s*[})\]]+[;,)]*\s*$|^\s*</?[a-zA-Z][^>]*>\s*$")
MAX_CODE_LINES = 12
MSG = ("Chặn: planner không viết code ({what}). Planner chỉ lên kế hoạch và điều phối. Giao worker: ghi vào spec bằng chữ "
       "muốn gì, file nào, số đo và ảnh mẫu nào, điều kiện xong; việc cần nhìn hình thì thêm dòng 'Cần nhìn hình: ...' để worker "
       "tự chạy và chụp. Không tìm cách ghi vòng qua lệnh khác. Đang làm dở thì giao phần còn lại cho worker ngay.")


def split_heredocs(cmd):
    """Tách phần thân heredoc khỏi lệnh: trả về (lệnh không còn thân, [(dòng mở, thân)])."""
    lines, out, bodies, i = cmd.split("\n"), [], [], 0
    while i < len(lines):
        line = lines[i]
        out.append(line)
        i += 1
        for m in HEREDOC.finditer(line):
            tag, body = next(g for g in m.groups() if g), []
            while i < len(lines) and lines[i].strip() != tag:
                body.append(lines[i])
                i += 1
            i += 1
            bodies.append((line, "\n".join(body)))
    return "\n".join(out), bodies


def blank_quotes(text):
    """Xoá chữ trong nháy (spec, câu trả lời), trừ khi là đích của >, >>, tee hoặc là đường dẫn (không có khoảng trắng)."""
    def sub(m):
        s = m.group(0)[1:-1]
        return s if s and not re.search(r"\s", s) and "=>" not in s else " _ "
    return re.sub(r"'[^']*'|\"(?:\\.|[^\"\\])*\"", sub, text)


def bash_reason(cmd):
    head, bodies = split_heredocs(cmd)
    plain = blank_quotes(head)
    targets = re.findall(r"(?<![-=<>\d&])(?:\d|&)?>>?\|?\s*([^\s;&|<>()]+)", plain)
    for m in re.finditer(r"(?:^|[\s;&|(])tee\s+((?:-\w+\s+)*[^;&|<>()\n]+)", plain):
        targets += m.group(1).split()
    for t in targets:
        if CODE.search(t):
            return "ghi file " + t.rsplit("/", 1)[-1]
        if HTML.search(t) and any(ACTIVE.search(b) for _, b in bodies):
            return "dựng trang chạy thử " + t.rsplit("/", 1)[-1]
    if re.search(r"(?:^|[\s;&|(])git\s+(?:-C\s+\S+\s+)?apply\b", plain) or re.search(r"(?:^|[;&|(]\s*|\n\s*)patch\s+-", plain):
        return "áp bản vá"
    for seg in re.split(r"&&|\|\||[;|\n(]", plain):
        w = seg.split()
        rig = RIG.match(seg.strip())
        if rig:
            return "chạy " + rig.group(1) + " để tự dựng hình"
        if not READERS.search(seg.strip()):
            if MODEL_RUN.search(seg) and not re.search(r"\s(?:--help|-h)(?=\s|$)", seg):
                return "tự gọi model khác làm, thay vì tạo task"
            run = RUN_FILE.search(seg) or RUN_SELF.search(seg.strip())
            name = run.group(run.lastindex or 0).split()[-1] if run else ""
            if run and not OWN.search(name):
                return "chạy script " + name.rsplit("/", 1)[-1]
        if re.search(r"(?:^|\s|/)g?sed\s", " " + seg) and re.search(r"\s-[a-zA-Z]*i", seg) or \
           re.search(r"(?:^|\s)perl\s", seg) and re.search(r"\s-[a-zA-Z0-9]*i", seg):
            hit = next((x for x in w if CODE.search(x) or HTML.search(x)), None)
            if hit:
                return "sửa file " + hit.rsplit("/", 1)[-1]
    scripts = [b for h, b in bodies if INTERP.search(h)]
    scripts += [m.group(1) or m.group(2) for m in re.finditer(
        r"(?:python[\d.]*|node|deno|bun|perl|ruby)\s+(?:-\w+\s+)*?-(?:c|e|p)\s+(?:'([^']*)'|\"((?:\\.|[^\"\\])*)\")", head)]
    for s in scripts:
        n = len(WRITES.findall(s))
        if not n:
            continue
        lits = [next(x for x in t if x) for t in LIT_TARGET.findall(s)]
        # Biết hết đích ghi thì xét đúng các đích đó; đích nằm trong biến thì xét mọi đường dẫn file code trong script
        # (và trong tham số truyền vào script)
        names = lits if len(lits) >= n else lits + [m[1] for m in CODE_LIT.findall(s)] + re.findall(r"[^\s'\"]+", plain)
        hit = next((x for x in names if CODE.search(x)), None)
        if hit:
            return "script ghi file code " + hit.rsplit("/", 1)[-1]
        page = next((x for x in names if HTML.search(x)), None)
        if page or ACTIVE.search(s) and len(lits) < n:
            return "script dựng trang " + (page or "chạy thử").rsplit("/", 1)[-1]
    return None


def file_reason(inp):
    path = str(inp.get("file_path") or inp.get("notebook_path") or "")
    if CODE.search(path):
        return "ghi file " + path.rsplit("/", 1)[-1]
    if HTML.search(path) and ACTIVE.search(str(inp.get("content") or inp.get("new_string") or "")):
        return "dựng trang chạy thử " + path.rsplit("/", 1)[-1]
    return None


def text_reason(text):
    if PATCH.search(text):
        return "đưa bản vá cho worker chép vào"
    n = sum(1 for x in text.split("\n") if CODE_LINE.match(x))
    return "nhét %d dòng code vào lời giao việc" % n if n > MAX_CODE_LINES else None


def reason(tool, inp):
    if tool == "Bash":
        return bash_reason(str(inp.get("command") or ""))
    if tool in ("Edit", "Write", "MultiEdit", "NotebookEdit"):
        return file_reason(inp)
    if tool == "SendMessage":
        m = inp.get("message") or inp.get("content") or ""
        return text_reason(m if isinstance(m, str) else json.dumps(m, ensure_ascii=False))
    return None


def main():
    if sys.argv[1:] == ["text"]:
        what = text_reason(sys.stdin.read())
        if what:
            print(MSG.format(what=what), file=sys.stderr)
        return 2 if what else 0
    try:
        data = json.load(sys.stdin)
        what = reason(data.get("tool_name"), data.get("tool_input") or {})
    except Exception:
        return 0
    if what:
        print(MSG.format(what=what), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
