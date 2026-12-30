#!/usr/bin/env python3
"""Báo mọi sự kiện của hệ thống vào khung chat planner, và phát hiện khi công việc đứng.

Planner là người quản lý: phải biết hết việc gì vừa xảy ra và tự xử lý. Người dùng chỉ nghe planner báo khi có việc
planner không tự quyết được. Không dùng model AI.

  planner-events.py add DỰ_ÁN "tin"   xếp một tin cần gửi ngay (dự án trống: mọi planner). lib/common.sh notify() gọi.
  planner-events.py add-quiet ...     như trên, tin chỉ để biết (notify -q).
  planner-events.py sync              (dispatcher, mỗi lượt; token board ở stdin) đọc thay đổi trên board, tìm chỗ
                                      đứng việc, rồi gõ các tin đang chờ vào ô nhập của planner thành một tin nhắn.

Tin nằm ở state/tell/<planner>/, mỗi tin một file, gửi được mới xóa. Dòng đầu "+": planner phải xử lý
(kẹt, lỗi, câu hỏi, POC xong), gửi ngay; "-": mọi thứ đang chạy êm (task chạy, xong, tạo PR, đã merge, người dùng sửa
trên web), không nhắn riêng mà đi kèm tin "+" tiếp theo.
Việc do chính planner làm (X-AHQ-Actor: planner) thì không báo lại.
"""
import calendar
import fcntl
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

HQ = os.environ.get("HQ") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATE = os.path.join(HQ, "state")
TELL = os.path.join(STATE, "tell")
ALERTS = os.path.join(STATE, "alerts")   # tin báo thẳng người dùng (alert_user trong lib/common.sh)
LOGOUT = os.path.join(STATE, "claude-logout")   # có file này là Claude trên máy hết đăng nhập (lib/common.sh)
LOGS = os.path.join(HQ, "logs")
SOCK_P = os.environ.get("AHQ_TMUX_P", "ahq-planner")
KEY = r"[A-Z][A-Z0-9]{0,3}-\d+"   # mã task: RED-12, task cũ T-12
SOCK_W = os.environ.get("AHQ_TMUX_W", "ahq-workers")
MAX_WORKERS = int(os.environ.get("MAX_WORKERS") or 3)


def minutes(name, default):
    try:
        return max(1, int(os.environ.get(name) or default)) * 60
    except ValueError:
        return default * 60


STUCK = minutes("ESCALATE_AFTER_MIN", 10)   # task chờ planner xử lý (đã báo ngay lúc dừng, đây là nhắc lại)
IDLE = minutes("IDLE_AFTER_MIN", 5)        # còn việc mà không worker nào chạy
SILENT = minutes("SILENT_AFTER_MIN", 20)    # worker đang chạy mà log không nhúc nhích
LONG = minutes("LONG_AFTER_MIN", 60)        # một task chạy quá lâu
UNMERGED = 45 * 60                          # epic dev xong mà chưa lên nhánh chính
UNSTARTED = 10 * 60                         # Ready/Resume, còn chỗ trống mà không được chạy
REPEAT, REPEAT_MAX = 15 * 60, 2 * 3600      # nhắc lại sau 15, 30, 60 rồi mỗi 120 phút tới khi hết kẹt
UNDELIVERED = 10 * 60
UNDELIVERED_AGAIN = 3 * 3600   # vẫn chưa gửi được thì ghi log lại
SHIP = minutes("SHIP_AFTER_MIN", 30)        # việc đã xong phải chờ việc khác cùng epic quá lâu
LOW = 10 * 60                               # ít worker chạy trong khi còn việc đang bắt chờ nhau
MIN_BUSY = min(3, MAX_WORKERS)

HEAD = "[Hệ thống agent-hq tự động báo, không phải người dùng]"
TAIL = "Không có gì phải làm thì trả lời: ok."
QUIET_MAX = 12                              # số tin "chỉ để biết" tối đa đi kèm, lấy tin mới nhất
WHO = {"web": "trên web", "cli": "từ app hoặc terminal", "worker": "worker", "dispatcher": "hệ thống"}
HUMAN = ("web", "cli")


def log(text):
    with open(os.path.join(LOGS, "agent-hq.log"), "a", encoding="utf-8") as f:
        f.write("[%s] %s\n" % (time.strftime("%F %T"), text))


def flat(text, limit=700):
    # Bỏ @ (mở bảng chọn file của Claude Code) và ký tự điều khiển
    text = re.sub(r"[\x00-\x1f\x7f\s]+", " ", str(text or "")).replace("@", "").strip()
    return text if len(text) <= limit else text[:limit - 1].rstrip() + "…"


def epoch(iso):
    m = re.match(r"(\d+)-(\d+)-(\d+)T(\d+):(\d+):(\d+)(\.\d+)?", iso or "")
    if not m:
        return 0.0
    return calendar.timegm(tuple(int(x) for x in m.groups()[:6]) + (0, 0, 0)) + float(m.group(7) or 0)


def ago(seconds):
    m = int(seconds // 60)
    return "%d phút" % m if m < 90 else "%.1f giờ" % (m / 60.0)


# ---------- Hàng tin ----------
def planner_map():
    """PLANNER_MAP: mỗi dòng "dự án=planner"."""
    pairs = [x.split("=", 1) for x in os.environ.get("PLANNER_MAP", "").split("\n") if "=" in x]
    return {p.strip(): n.strip() for p, n in pairs}


def tag(project):
    """"[dự án] " khi planner quản lý nhiều repo (nhóm dự án): đọc tin là biết việc thuộc repo nào."""
    pmap = planner_map()
    return "[%s] " % project if project in pmap and list(pmap.values()).count(pmap[project]) > 1 else ""


COUNT = 0


def add(planner, text, urgent=True):
    global COUNT
    COUNT += 1
    d = os.path.join(TELL, planner)
    os.makedirs(d, exist_ok=True)
    name = "%014.3f-%05d-%04d" % (time.time(), os.getpid(), COUNT)
    tmp = os.path.join(d, "." + name)
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(("+" if urgent else "-") + flat(text, 1100))
    os.rename(tmp, os.path.join(d, name))


def add_for(project, text, pmap, urgent=True):
    names = [pmap[project]] if project in pmap else sorted(set(pmap.values()))
    for n in names:
        add(n, text, urgent)


# ---------- Board ----------
class Gone(Exception):
    pass


def board(token):
    base = os.environ["AHQ_URL"].rstrip("/") + "/api/"

    def get(path):
        req = urllib.request.Request(base + path, headers={
            "Authorization": "Bearer " + token, "X-AHQ-Actor": "dispatcher", "User-Agent": "agent-hq"})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 404:
                raise Gone()
            raise
    return get


def describe(task, events):
    """(tin, cần gửi ngay) cho các sự kiện mới của một task; None nếu không có gì để báo."""
    chain, notes, who, urgent, cost = [], [], [], False, ""
    status = task.get("status")
    # Chỉ gửi ngay khi task lỗi hoặc đang dừng chờ. Xong, đã merge, người dùng tự sửa trên web: planner không phải làm gì
    for e in events:
        actor, kind, detail = e.get("actor"), e.get("kind"), e.get("detail") or ""
        if actor == "planner":
            continue
        human = actor in HUMAN
        if kind == "created":
            chain = [detail]
            notes.append("task mới tạo %s" % WHO.get(actor, actor))
        elif kind == "status":
            a, _, b = detail.partition(" → ")
            if not chain or chain[-1] != a:
                chain.append(a)
            chain.append(b)
            urgent = urgent or (b == status and b in ("Failed", "Needs approval"))
        elif kind == "question":
            if status in ("Needs approval", "Failed"):
                notes = [n for n in notes if not n.startswith(("câu hỏi: ", "lý do: "))]
                notes.append(("câu hỏi: " if status == "Needs approval" else "lý do: ") + flat(detail, 600))
        elif kind == "answer":
            notes.append(("trả lời (%s): " % WHO.get(actor, actor)) + flat(detail, 500) if human
                         else "hệ thống dặn worker: " + flat(detail, 200))
        elif kind == "pr":
            notes.append("PR " + detail)
        elif kind == "run":
            m = re.search(r"cost=\$([\d.]+) turns=(\d+)", detail)
            if m:
                cost = "$%.2f, %s bước" % (float(m.group(1)), m.group(2))
            continue
        elif kind == "edit" and human:
            notes.append("sửa %s: %s" % (WHO[actor], detail))
        else:
            continue
        label = WHO.get(actor, actor)
        if kind == "status" and human and label not in who:
            who.append(label)
    if not chain and not notes:
        return None
    text = '%s%s "%s"' % (tag(task.get("project")), task.get("key"), flat(task.get("name"), 120))
    if chain:
        text += ": " + " → ".join(chain)
        if who:
            text += " (%s)" % ", ".join(who)
    if cost:
        text += " [lần chạy vừa rồi %s]" % cost
    if notes:
        text += "; " + "; ".join(notes)
    if status == "Needs approval" and chain:
        text += ". Worker đang dừng chờ: trả lời ngay bằng skill ahq-answer"
    elif status == "Failed" and chain:
        text += ". Xem log, sửa spec rồi cho chạy lại, hoặc hủy"
    return text, urgent


def collect(get, st, pmap):
    """Báo các thay đổi trên board từ lần trước. Trả về danh sách task đang mở."""
    open_tasks = get("tasks?open=1")
    now_open = {str(t["id"]): t for t in open_tasks}
    seen = st.setdefault("tasks", {})
    if "since" not in st:   # lần đầu: chỉ ghi mốc, không báo lại chuyện cũ
        for i, t in now_open.items():
            seen[i] = {"u": t["updated_at"], "open": True, "k": t["key"]}
        st["since"] = max([t["updated_at"] for t in open_tasks] or [time.strftime("%FT%T.000Z", time.gmtime())])
        return open_tasks
    since = st["since"]
    changed = [i for i, t in now_open.items() if seen.get(i, {}).get("u") != t["updated_at"] or not seen[i].get("open")]
    changed += [i for i, x in seen.items() if x.get("open") and i not in now_open]
    for i in sorted(changed, key=int):
        x = seen.get(i)
        try:
            task = now_open.get(i) or get("tasks/" + i)
            events = get("tasks/%s/events" % i)
        except Gone:
            add_for("", "%s đã bị xóa khỏi board" % ((x or {}).get("k") or "T-" + i), pmap, urgent=False)
            seen.pop(i, None)
            continue
        if x and x.get("e") is not None:
            new = [e for e in events if e["id"] > x["e"]]
        else:
            base = epoch(x["u"] if x else since) + 0.5
            new = [e for e in events if epoch(e["at"]) > base]
        line = describe(task, sorted(new, key=lambda e: e["id"]))
        if line:
            add_for(task.get("project") or "", line[0], pmap, line[1])
        seen[i] = {"u": task["updated_at"], "open": i in now_open, "k": task["key"], "e": max([e["id"] for e in events] or [0])}
        st["since"] = max(st["since"], task["updated_at"])
    closed = sorted((i for i, x in seen.items() if not x.get("open")), key=int)
    for i in closed[:-2000]:
        del seen[i]
    return open_tasks


# ---------- Đứng việc ----------
def tmux(sock, *args):
    return subprocess.run(["tmux", "-L", sock, "-u"] + list(args), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          timeout=15)


def worker_windows():
    out = tmux(SOCK_W, "list-windows", "-t", "workers", "-F", "#W").stdout.decode("utf-8", "replace")
    return {w for w in out.split("\n") if re.match(KEY + "$", w)}


def mtime(*paths):
    times = [os.path.getmtime(p) for p in paths if os.path.exists(p)]
    return max(times) if times else 0


def merging(now):
    """Đang đẩy hoặc merge PR của một epic (chạy test, build, chờ CI): task sau chờ vài phút là bình thường."""
    if not os.path.isdir(STATE):
        return False
    return any(f.startswith("epic-") and f.endswith((".pr-running", ".merge.lock")) and now - mtime(os.path.join(STATE, f)) < 20 * 60
               for f in os.listdir(STATE))


def waits_user(t, by_id, depth=0):
    """Đã hỏi người dùng (ahq escalate), hoặc chờ một task như vậy hay còn ở Backlog: đứng là đúng, không phải kẹt."""
    if t["status"] == "Needs approval" and t.get("escalated"):
        return True
    return depth < 20 and t["status"] == "Waiting" and any(
        by_id[b]["status"] == "Backlog" or waits_user(by_id[b], by_id, depth + 1)
        for b in t.get("blocked_by") or [] if b in by_id)


def problems(tasks, windows, limited, now, st):
    """{khóa: tin} các chỗ đang đứng trong những task này (của một planner)."""
    out = {}
    by_id = {t["id"]: t for t in tasks}
    active = [t for t in tasks if t["status"] not in ("Backlog", "Failed") and not waits_user(t, by_id)]
    for t in tasks:
        key, status, age = t["key"], t["status"], now - epoch(t["updated_at"])
        name = '%s%s "%s"' % (tag(t.get("project")), key, flat(t.get("name"), 80))
        if key in windows:
            started = mtime(os.path.join(STATE, key + ".pid")) or now
            last = max(mtime(os.path.join(LOGS, key + ".log"), os.path.join(LOGS, key + ".jsonl")), started)
            if now - last >= SILENT:
                out["silent-" + key] = ("%s: worker im %s không ra thêm dòng log nào, có thể treo. Xem logs/%s.log; treo thật "
                                        "thì chạy: ahq restart %s \"lời dặn\"" % (name, ago(now - last), key, key))
            elif now - started >= LONG:
                out["long-" + key] = ("%s đã chạy %s. Xem logs/%s.log: đang làm phần chính thì để chạy tiếp; đang đo, thử lan man "
                                      "hoặc lặp một chỗ thì chạy: ahq restart %s \"chốt phần nào, bỏ phần nào\""
                                      % (name, ago(now - started), key, key))
            continue
        if status in ("Needs approval", "Failed", "Review") and age >= STUCK:
            todo = {"Needs approval": "chờ trả lời", "Failed": "bị lỗi mà chưa ai xử lý",
                    "Review": "dev xong mà chưa ghép được vào epic (ahq merge %s)" % key}[status]
            if waits_user(t, by_id):
                todo = "đang chờ người dùng trả lời (nhắc họ trong khung chat, kèm PushNotification)"
            out["stuck-%s-%s" % (key, status)] = "%s: %s đã %s" % (name, todo, ago(age))
        if status in ("Ready", "Resume") and age >= UNSTARTED and len(windows) < MAX_WORKERS and not limited:
            out["unstarted-" + key] = ("%s ở %s đã %s, còn chỗ trống mà không được chạy. Xem logs/agent-hq.log, rồi: ahq dispatch"
                                       % (name, status, ago(age)))
        if status == "Waiting":
            dead = [b for b in t.get("blocked_by") or []
                    if (b in by_id and by_id[b]["status"] == "Failed")]
            if dead:
                out["dead-" + key] = "%s chờ %s đang Failed nên sẽ không bao giờ chạy: xử lý task đó hoặc bỏ phụ thuộc" % (
                    name, ", ".join(by_id[b]["key"] for b in dead))
    mine = [t for t in tasks if t["key"] in windows]
    if active and not mine and len(windows) < MAX_WORKERS and not limited and not merging(now):
        since = st.setdefault("idle_since", now)
        if now - since >= IDLE:
            rows = ", ".join("%s %s" % (t["key"], t["status"]) for t in active[:12])
            out["idle"] = ("CẢ HỆ THỐNG ĐỨNG %s: còn %d việc mà không worker nào chạy (%s). Tìm chỗ kẹt và cho chạy tiếp ngay"
                           % (ago(now - since), len(active), rows))
            # Tin này đã liệt kê các task đang chờ: không nhắc riêng từng task nữa
            for t in active:
                out.pop("stuck-%s-%s" % (t["key"], t["status"]), None)
    else:
        st.pop("idle_since", None)
    return out


def unmerged_epics(projects, open_tasks, now):
    out = {}
    if os.environ.get("AUTO_MERGE") != "1" or not os.path.isdir(STATE):
        return out
    for f in os.listdir(STATE):
        if not (f.startswith("epic-") and f.endswith(".done")):
            continue
        for p in projects:
            if not f.startswith("epic-%s-" % p):
                continue
            name = f[len("epic-%s-" % p):-len(".done")]
            if any(t.get("project") == p and (t.get("epic") or "").split("/")[-1] == name for t in open_tasks):
                continue
            age = now - mtime(os.path.join(STATE, f))
            if age >= UNMERGED:
                out["epic-%s-%s" % (p, name)] = ("epic/%s (%s) dev xong đã %s mà chưa lên nhánh chính. Xem vì sao: "
                                                "ahq epic-check %s --project %s" % (name, p, ago(age), name, p))
    return out


def repo_dirs():
    """PROJECT_DIRS: mỗi dòng "dự án=nhánh chính=thư mục repo"."""
    rows = [x.split("=", 2) for x in os.environ.get("PROJECT_DIRS", "").split("\n") if x.count("=") >= 2]
    return {p: (base, os.path.expanduser(d)) for p, base, d in rows}


def finished_in(project, epic):
    """[(lúc ghép, mã task)] các task đã ghép vào epic mà chưa lên nhánh chính (đọc nhánh epic trên máy). Epic tách
    ra bằng ahq ship mang theo code của epic gốc: bỏ phần trước điểm tách, phần đó lên live theo epic gốc."""
    base, repo = repo_dirs().get(project, ("", ""))
    if not repo:
        return []

    def git(*args):
        return subprocess.run(["git", "-C", repo] + list(args), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20)

    split = git("config", "branch.%s.ahqsplit" % epic).stdout.decode().split()
    r = git("log", "refs/heads/" + epic, "--no-merges", "--format=%ct %s", "--not", "refs/remotes/origin/" + base, *split)
    rows = re.findall(r"^(\d+) (%s): " % KEY, r.stdout.decode("utf-8", "replace"), re.M) if r.returncode == 0 else []
    return sorted((int(t), k) for t, k in rows)


def shippable(tasks, now):
    """Epic có việc xong nằm chờ quá lâu vì việc khác cùng epic còn dở."""
    out, epics = {}, {}
    for t in tasks:
        if t.get("epic") and t["status"] != "Backlog":
            epics.setdefault((t["project"], t["epic"]), []).append(t)
    for (project, epic), left in epics.items():
        # Task sửa PR là phần của chính lượt lên live: tách ra thì PR không sửa được
        if any((t.get("name") or "").startswith("Sửa PR ") for t in left):
            continue
        open_keys = {t["key"] for t in left}
        done = [(at, k) for at, k in finished_in(project, epic) if k not in open_keys]
        if not done or now - done[0][0] < SHIP:
            continue
        name = epic.split("/")[-1]
        out["ship-%s-%s" % (project, name)] = (
            "%s%s có %d việc xong nằm chờ %s (%s) vì còn %s. Phần xong dùng riêng được thì cho lên live trước: ahq ship %s "
            "--project %s (việc dở tự chuyển sang epic mới, worker đang chạy không bị ngắt). Các phần phải lên cùng nhau, hoặc "
            "việc dở sắp xong, thì để nguyên" % (
                tag(project), epic, len(done), ago(now - done[0][0]), ", ".join(k for _, k in done[:8]),
                ", ".join("%s %s" % (t["key"], t["status"]) for t in left[:8]), name, project))
    return out


def chained(tasks, windows, limited, now, st):
    """Ít worker chạy mà còn việc bị xếp chờ nhau: nhắc planner xem lại, mỗi cặp chờ một lần."""
    by_id = {t["id"]: t for t in tasks}
    pairs = {}
    for t in tasks:
        if t["status"] == "Waiting" and not waits_user(t, by_id):
            for b in t.get("blocked_by") or []:
                if b in by_id and by_id[b]["status"] not in ("Backlog", "Failed"):
                    pairs["%s<%s" % (t["key"], by_id[b]["key"])] = '%s%s "%s" chờ %s' % (
                        tag(t.get("project")), t["key"], flat(t.get("name"), 60), by_id[b]["key"])
    asked = st.setdefault("asked", [])
    asked[:] = [p for p in asked if p in pairs]
    queued = any(t["status"] in ("Ready", "Resume") for t in tasks)
    if not pairs or not 0 < len(windows) < MIN_BUSY or queued or limited:
        st.pop("low_since", None)
        return None
    since = st.setdefault("low_since", now)
    new = [p for p in pairs if p not in asked][:8]
    if now - since < LOW or not new:
        return None
    asked.extend(new)
    first = new[0].split("<")[0]
    return ("NÊN LÀM: mới %d/%d worker chạy mà %d việc đang bị xếp chờ nhau: %s. Việc nào không cần code của việc trước thì cho "
            'chạy ngay, ví dụ: ahq update %s --blocked-by "" --status Ready. Sửa cùng file mà khác chỗ vẫn chạy song song được, '
            "conflict thì hệ thống tự cho worker gỡ. Việc thật sự phải chờ thì để nguyên"
            % (len(windows), MAX_WORKERS, len(new), "; ".join(pairs[p] for p in new), first))


def watch(open_tasks, st, pmap, now=None, windows=None, limited=None):
    now = now or time.time()
    windows = worker_windows() if windows is None else windows
    if limited is None:
        try:
            with open(os.path.join(STATE, "claude-limit")) as f:
                limited = int(f.readline()) > now
        except (OSError, ValueError):
            limited = False
        limited = limited or os.path.exists(LOGOUT)
    for planner in sorted(set(pmap.values())):
        w = st.setdefault("watch", {}).setdefault(planner, {})
        projects = [p for p, n in pmap.items() if n == planner]
        tasks = [t for t in open_tasks if t.get("project") in projects]
        found = problems(tasks, windows, limited, now, w)
        found.update(unmerged_epics(projects, open_tasks, now))
        found.update(shippable(tasks, now))
        low = chained(tasks, windows, limited, now, w)
        if low:
            add(planner, low)
        told = w.setdefault("told", {})
        for k in list(told):
            if k not in found:
                del told[k]
        for k, text in found.items():
            x, advice = told.get(k), k.startswith("ship-")
            if x and now - x["at"] < min((4 if advice else 1) * REPEAT * 2 ** (x["n"] - 1), REPEAT_MAX) - 30:
                continue
            told[k] = {"at": now, "n": (x["n"] if x else 0) + 1}
            add(planner, ("NÊN LÀM: " if advice else "KẸT: ") + text + ("" if not x else " (nhắc lần %d)" % told[k]["n"]))


# ---------- Gửi vào ô nhập ----------
ANSI = re.compile(r"\x1b\[[0-9;]*m")


def input_text(screen):
    """Chữ đang có trong ô nhập (bỏ gợi ý in mờ). None nếu không thấy ô nhập: phiên chưa mở, hoặc đang hiện hộp thoại hỏi
    quyền. Gõ Enter vào hộp thoại là bấm đồng ý thay người dùng, nên khi đó tuyệt đối không gửi."""
    lines = screen.split("\n")
    for i in range(len(lines) - 1, 0, -1):
        if not ANSI.sub("", lines[i]).startswith("❯"):
            continue
        if not ANSI.sub("", lines[i - 1]).startswith("─" * 10):
            return None
        text = re.sub(r"\x1b\[2m.*?(?:\x1b\[(?:0|22)?m|$)", "", lines[i])
        return ANSI.sub("", text)[1:].replace("\xa0", " ").strip()
    return None


def read_input(planner):
    r = tmux(SOCK_P, "capture-pane", "-p", "-e", "-t", "planner:" + planner)
    return input_text(r.stdout.decode("utf-8", "replace")) if r.returncode == 0 else None


def compose(items):
    """Các dòng của một tin nhắn: việc cần xử lý trước, rồi việc chỉ để biết (mỗi task, mỗi epic một dòng mới nhất)."""
    urgent = [t[1:] for t in items if t.startswith("+")]
    quiet, seen = [], set()
    for t in reversed([t[1:] for t in items if not t.startswith("+")]):
        key = re.match(r"(?:\[[^\]]*\] )?(%s) " % KEY, t) or re.search(r"(\bepic/[\w.-]*\w)", t)
        if key and key.group(1) in seen:
            continue
        seen.add(key.group(1) if key else t)
        quiet.append(flat(t, 220))
    more = len(quiet) - QUIET_MAX
    quiet = quiet[:QUIET_MAX][::-1]
    if quiet:
        quiet.insert(0, "Để biết thêm, không cần làm gì%s:" % (" (bỏ bớt %d tin cũ hơn)" % more if more > 0 else ""))
    return ["• " + x for x in urgent] + quiet[:1] + ["- " + x for x in quiet[1:]]


def deliver(planner, lines):
    target = "planner:" + planner
    rows = [HEAD] + lines + [TAIL]
    for n, row in enumerate(rows):
        if n and tmux(SOCK_P, "send-keys", "-t", target, "C-j").returncode:
            return False
        # "--": thiếu nó thì dòng bắt đầu bằng "-" bị tmux hiểu là tùy chọn, tin đứt giữa chừng và nằm lại trong ô nhập
        r = tmux(SOCK_P, "send-keys", "-t", target, "-l", "--", row)
        if r.returncode:
            log("planner-%s: tmux không gõ được dòng tin: %s" % (planner, flat(r.stderr.decode("utf-8", "replace"), 200)))
            return False
        time.sleep(0.15)
    time.sleep(0.8)
    tmux(SOCK_P, "send-keys", "-t", target, "Enter")
    time.sleep(1.2)
    if (read_input(planner) or "").startswith(("[Hệ thống agent-hq", "[Pasted text")):
        tmux(SOCK_P, "send-keys", "-t", target, "Enter")
    return True


def unalert(planner):
    try:
        os.remove(os.path.join(ALERTS, "planner-" + planner))
    except OSError:
        pass


def flush(st, now=None):
    now = now or time.time()
    late = st.setdefault("late", {})
    if os.path.exists(LOGOUT):
        return   # Claude hết đăng nhập: planner không trả lời được, giữ tin lại tới khi đăng nhập xong (người dùng đã được báo)
    for f in os.listdir(ALERTS) if os.path.isdir(ALERTS) else []:
        if f.startswith("planner-") and not os.path.isdir(os.path.join(TELL, f[len("planner-"):])):
            unalert(f[len("planner-"):])   # planner đã bị xóa
    for planner in sorted(os.listdir(TELL)) if os.path.isdir(TELL) else []:
        d = os.path.join(TELL, planner)
        if planner.startswith(".") or not os.path.isdir(d):
            continue
        items = []
        for f in sorted(x for x in os.listdir(d) if not x.startswith(".")):
            p = os.path.join(d, f)
            if now - os.path.getmtime(p) > 2 * 86400:
                os.remove(p)
                continue
            with open(p, encoding="utf-8") as h:
                items.append((p, h.read()))
        if not any(t.startswith("+") for _, t in items):
            unalert(planner)
            continue
        current = read_input(planner)
        if current and current.startswith(HEAD[:20]):
            # Tin của chính hệ thống còn nằm lại từ lượt trước (không phải chữ người dùng gõ dở): gửi nốt cho trống ô nhập
            log("planner-%s: tin của hệ thống còn nằm trong ô nhập, bấm gửi nốt" % planner)
            tmux(SOCK_P, "send-keys", "-t", "planner:" + planner, "Enter")
            time.sleep(1.5)
            current = read_input(planner)
        if current != "":
            oldest = min(os.path.getmtime(p) for p, t in items if t.startswith("+"))
            if now - oldest >= UNDELIVERED and now - late.get(planner, 0) >= UNDELIVERED_AGAIN:
                late[planner] = now
                why = ("ô nhập đang có chữ gõ dở" if current else "cửa sổ chưa mở hoặc đang đứng ở một hộp thoại")
                log("planner-%s không nhận được tin đã %s: %s" % (planner, ago(now - oldest), why))
                # Quản lý không làm việc thì chỉ còn người dùng xử lý được
                os.makedirs(ALERTS, exist_ok=True)
                with open(os.path.join(ALERTS, "planner-" + planner), "w", encoding="utf-8") as h:
                    h.write("planner-%s không nhận được tin của hệ thống: %s. Mở planner đó để xem.\n" % (planner, why))
            continue
        late.pop(planner, None)
        unalert(planner)
        lines = compose([t for _, t in items])
        if deliver(planner, lines):
            for p, _ in items:
                os.remove(p)
            log("báo planner-%s %d tin: %s" % (planner, len(items), flat(" | ".join(x[:90] for x in lines), 400)))


def main():
    pmap = planner_map()
    if sys.argv[1:2] in (["add"], ["add-quiet"]) and len(sys.argv) == 4:
        return add_for(sys.argv[2], sys.argv[3], pmap, sys.argv[1] == "add")
    if sys.argv[1:] != ["sync"]:
        sys.exit(__doc__)
    os.makedirs(TELL, exist_ok=True)
    lock = open(os.path.join(TELL, ".lock"), "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return   # lượt khác đang gửi
    path = os.path.join(TELL, ".seen.json")
    try:
        with open(path, encoding="utf-8") as f:
            st = json.load(f)
    except (OSError, ValueError):
        st = {}
    try:
        watch(collect(board(sys.stdin.readline().strip()), st, pmap), st, pmap)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as e:
        log("planner-events: không đọc được board: %s" % flat(e, 200))
    flush(st)
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(st, f)
    os.replace(path + ".tmp", path)


if __name__ == "__main__":
    main()
