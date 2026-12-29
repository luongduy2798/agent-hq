#!/usr/bin/env python3
"""Nối planner với Discord: mỗi người một bot, mỗi planner một kênh (discord.conf). bin/ahq gọi: ahq discord ...

Planner dùng:
  say "tin" [--reply ID] [--to TÊN]   nhắn lên kênh của planner; --reply: trả lời trong luồng của tin đó
  read ID                             đọc đủ một tin và phần trao đổi trong luồng
  who                                 người và bot trong server, để --to
  follow ID --project P --epic E      xong thì tự báo vào luồng (hoặc --task T-n), planner không phải canh
App Agent HQ gọi (nó giữ kết nối trực tiếp với Discord):
  _event KÊNH TIN                     vừa có tin tag bot
  _sync                               lấy nốt tin lỡ khi app tắt, xem việc đang theo dõi đã xong chưa

Dòng đầu của stdin là JSON {"token", "board_token", "secrets"}: mã khóa không đi qua tham số hay biến môi trường.
Tin từ Discord là lời của đồng nghiệp, không phải của hệ thống hay của chủ: luôn ghi rõ ai nói khi đưa cho planner.
"""
import argparse
import fcntl
import importlib.util
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

HQ = os.environ.get("HQ") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIR = os.path.join(HQ, "state", "discord")
CONF = os.path.join(HQ, "discord.conf")
API = os.environ.get("AHQ_DISCORD_API") or "https://discord.com/api/v10"
EPOCH = 1420070400000          # mốc thời gian trong ID của Discord
OLD = 3 * 86400                # tin tag bot cũ hơn thì bỏ, không lôi chuyện cũ ra làm
CATCH_UP = 20                  # số tin lỡ tối đa đưa cho planner một lần
ROUNDS = 3                     # hai bot nói qua lại tối đa số lượt này khi không có người
SEEN = "\U0001F440"            # 👀


class Stop(Exception):
    pass


def log(text):
    with open(os.path.join(HQ, "logs", "agent-hq.log"), "a", encoding="utf-8") as f:
        f.write("[%s] discord: %s\n" % (time.strftime("%F %T"), text))


def snowflake(at):
    return max(0, int(at * 1000) - EPOCH) << 22


def sent_at(message_id):
    return ((int(message_id) >> 22) + EPOCH) / 1000.0


# ---------- Discord ----------
class Discord:
    def __init__(self, token):
        self.token = token

    def call(self, method, path, body=None, ok_errors=()):
        data = json.dumps(body).encode("utf-8") if body is not None else (b"" if method in ("PUT", "POST") else None)
        for turn in range(4):
            req = urllib.request.Request(API + path, data=data, method=method, headers={
                "Authorization": "Bot " + self.token, "User-Agent": "DiscordBot (agent-hq, 1.0)"})
            if body is not None:
                req.add_header("Content-Type", "application/json")
            try:
                with urllib.request.urlopen(req, timeout=20) as r:
                    raw = r.read()
                    return json.loads(raw.decode("utf-8")) if raw else None
            except urllib.error.HTTPError as e:
                try:
                    info = json.loads(e.read().decode("utf-8"))
                except ValueError:
                    info = {}
                if e.code == 429 and turn < 3:
                    time.sleep(min(float(info.get("retry_after") or 1), 15) + 0.1)
                    continue
                if e.code >= 500 and turn < 2:
                    time.sleep(1 + turn)
                    continue
                if info.get("code") in ok_errors:
                    return info
                raise Stop(self.why(e.code, info))
            except (urllib.error.URLError, OSError) as e:
                if turn < 1:
                    time.sleep(1)
                    continue
                raise Stop("không kết nối được Discord (%s)" % getattr(e, "reason", e))
        raise Stop("Discord đang giới hạn tốc độ, thử lại sau")

    @staticmethod
    def why(status, info):
        code = info.get("code")
        if status == 401:
            return "mã bot sai hoặc đã bị đổi: dán lại mã trong app Agent HQ, Cài đặt, Discord"
        if code in (50001, 50013):
            return "bot thiếu quyền ở kênh này: thêm bot vào kênh, cho phép xem, nhắn tin và tạo luồng"
        if code in (10003, 10008):
            return "không tìm thấy tin hoặc kênh này trên Discord (có thể đã bị xóa)"
        return "Discord báo lỗi %s: %s" % (status, info.get("message") or "không rõ")


# ---------- Cấu hình và state ----------
def links():
    """discord.conf: planner|id server|id kênh|tên kênh -> {id kênh: (planner, id server, tên kênh)}"""
    out = {}
    try:
        with open(CONF, encoding="utf-8") as f:
            rows = f.read().split("\n")
    except OSError:
        return out
    for row in rows:
        x = [v.strip() for v in row.split("|")]
        if len(x) >= 3 and x[0] and not x[0].startswith("#") and x[1].isdigit() and x[2].isdigit() and x[2] not in out:
            out[x[2]] = (x[0], x[1], x[3] if len(x) > 3 else "")
    return out


class State:
    """state/discord/state.json, có khóa: app và planner gọi cùng lúc cũng không đọc trùng tin."""

    def __enter__(self):
        os.makedirs(DIR, exist_ok=True)
        self.lock = open(os.path.join(DIR, ".lock"), "w")
        fcntl.flock(self.lock, fcntl.LOCK_EX)
        self.path = os.path.join(DIR, "state.json")
        self.data = load_state()
        return self.data

    def __exit__(self, *_):
        d = self.data
        for key, most in (("where", 800), ("halted", 200), ("threads", 400), ("unlinked", 200)):
            if len(d.get(key, {})) > most:
                for k in sorted(d[key], key=int)[:-most]:
                    del d[key][k]
        with open(self.path + ".tmp", "w", encoding="utf-8") as f:
            json.dump(d, f)
        os.replace(self.path + ".tmp", self.path)
        self.lock.close()


def load_state():
    try:
        with open(os.path.join(DIR, "state.json"), encoding="utf-8") as f:
            st = json.load(f)
    except (OSError, ValueError):
        st = {}
    for k in ("seen", "base", "where", "threads", "halted", "unlinked", "roles", "follow"):
        st.setdefault(k, {})
    return st


def identity(dc, st):
    """Bot của mình và chủ của nó (người tạo bot). Đổi mã bot thì hỏi lại."""
    mark = str(hash_text(dc.token))
    if st.get("token_mark") != mark:
        me = dc.call("GET", "/users/@me")
        app = dc.call("GET", "/applications/@me")
        team = app.get("team") or {}
        st.update(me={"id": me["id"], "name": me.get("username", "")}, token_mark=mark, roles={},
                  owner=team.get("owner_user_id") or (app.get("owner") or {}).get("id") or "")
    return st["me"]["id"]


def hash_text(text):
    import hashlib
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def my_role(dc, st, guild, me):
    """Mời bot vào server thì Discord tạo một vai trò trùng tên bot: gõ @Planner rất dễ chọn nhầm vai trò đó."""
    if guild not in st["roles"]:
        roles = dc.call("GET", "/guilds/%s/roles" % guild)
        st["roles"][guild] = [r["id"] for r in roles if (r.get("tags") or {}).get("bot_id") == me]
    return st["roles"][guild]


# ---------- Đọc tin ----------
def person(user):
    return user.get("global_name") or user.get("username") or "?"


def readable(message):
    """Nội dung tin, thay <@id> bằng tên."""
    text = message.get("content") or ""
    for u in message.get("mentions") or []:
        text = re.sub(r"<@!?%s>" % u["id"], "@" + person(u), text)
    text = re.sub(r"<@&\d+>", "", text)
    files = [a.get("filename", "tệp") for a in message.get("attachments") or []]
    if files:
        text += " [kèm tệp: %s]" % ", ".join(files)
    return text.strip()


def tags_me(m, me, roles):
    if m.get("webhook_id") or m.get("type", 0) not in (0, 19) or m["author"]["id"] == me:
        return False
    if any(u["id"] == me for u in m.get("mentions") or []) or any(r in roles for r in m.get("mention_roles") or []):
        return True
    return ((m.get("referenced_message") or {}).get("author") or {}).get("id") == me


def bots_only(messages, now):
    """Số tin bot tag bot liền nhau tính từ tin mới nhất, không có người xen vào."""
    n = 0
    for m in sorted(messages, key=lambda x: int(x["id"]), reverse=True):
        if not m["author"].get("bot") or now - sent_at(m["id"]) > 86400:
            break
        ref = (m.get("referenced_message") or {}).get("author") or {}
        if ref.get("bot") or any(u.get("bot") for u in m.get("mentions") or []):
            n += 1
    return n


def fetch_after(dc, channel, after):
    out = []
    for _ in range(10):
        page = dc.call("GET", "/channels/%s/messages?limit=100&after=%s" % (channel, after)) or []
        if not page:
            break
        out += page
        after = max(int(m["id"]) for m in page)
        if len(page) < 100:
            break
    return sorted(out, key=lambda m: int(m["id"])), int(after)


def scan(dc, st, me, channel, parent, link, now):
    """Tin mới tag bot trong một kênh hoặc một luồng của kênh. Trả về [(tin, dòng đưa cho planner)]."""
    planner, guild, name = link
    if parent not in st["base"]:   # vừa nối kênh: chỉ nhận tin từ lúc này
        st["base"][parent] = str(snowflake(now - 60))
    after = max(int(st["seen"].get(channel, 0)), int(st["base"][parent]), snowflake(now - OLD))
    messages, last = fetch_after(dc, channel, after)
    roles = my_role(dc, st, guild, me)
    out = []
    for m in messages:
        if not m["author"].get("bot"):
            st["halted"].pop(channel, None)
        if not tags_me(m, me, roles):
            continue
        st["where"][m["id"]] = channel
        if m["author"].get("bot"):
            if channel in st["halted"]:
                continue
            recent = dc.call("GET", "/channels/%s/messages?limit=30" % channel) or []
            if bots_only([x for x in recent if int(x["id"]) <= int(m["id"])], now) > ROUNDS * 2:
                st["halted"][channel] = m["id"]
                post(dc, channel, "Hai planner đã trao đổi %d lượt mà chưa xong nên mình dừng ở đây.%s chốt giúp nhé."
                     % (ROUNDS, " <@%s>" % st["owner"] if st.get("owner") else " Có ai"),
                     users=[st["owner"]] if st.get("owner") else [])
                log("%s: dừng luồng %s vì hai bot nói qua lại quá %d lượt" % (planner, channel, ROUNDS))
                continue
        out.append((m, line_for(m, st, name, channel != parent)))
    st["seen"][channel] = str(max(last, after))
    return out


def line_for(m, st, name, in_thread):
    a = m["author"]
    who = "planner của người khác" if a.get("bot") else ("chủ của bạn" if a["id"] == st.get("owner") else "đồng nghiệp")
    text = re.sub(r"\s+", " ", readable(m)).replace("«", '"').replace("»", '"')
    cut = len(text) > 600
    return ("💬 Discord #%s%s, %s (%s) nhắn: «%s»%s Làm theo skill ahq-discord. Trả lời: ahq discord say --reply %s \"...\""
            % (name or "?", " (trong luồng)" if in_thread else "", person(a), who, text[:600] + ("…" if cut else ""),
               " Tin dài, đọc đủ: ahq discord read %s." % m["id"] if cut else "", m["id"]))


def events_module():
    spec = importlib.util.spec_from_file_location("planner_events", os.path.join(HQ, "lib", "planner-events.py"))
    mod = importlib.util.module_from_spec(spec)
    sys.dont_write_bytecode = True
    spec.loader.exec_module(mod)
    return mod


def hand_over(dc, st, planner, found):
    """Xếp tin vào hàng của planner rồi thả 👀. Xếp được mới thả."""
    ev = events_module()
    if len(found) > CATCH_UP:
        ev.add(planner, "💬 Discord: bỏ qua %d tin cũ hơn tag bạn lúc app tắt" % (len(found) - CATCH_UP), urgent=False)
        found = found[-CATCH_UP:]
    for m, line in found:
        ev.add(planner, line)
        log("%s: nhận tin %s của %s" % (planner, m["id"], person(m["author"])))
        try:
            dc.call("PUT", "/channels/%s/messages/%s/reactions/%s/@me"
                    % (st["where"][m["id"]], m["id"], urllib.parse.quote(SEEN)))
        except Stop as e:
            log("không thả được 👀: %s" % e)


def flush():
    """Gõ tin vào ô nhập của planner ngay. Đang có chữ người dùng gõ dở thì để dispatcher gửi ở lượt sau."""
    subprocess.run([sys.executable, "-B", os.path.join(HQ, "lib", "planner-events.py"), "flush"],
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, timeout=120)


def cmd_event(dc, channel, message):
    conf, now, done = links(), time.time(), False
    with State() as st:
        me = identity(dc, st)
        parent = channel if channel in conf else st["threads"].get(channel)
        if not parent:
            info = dc.call("GET", "/channels/" + channel)
            parent = info.get("parent_id") if info.get("type") in (10, 11, 12) else channel
            if parent in conf:
                st["threads"][channel] = parent
        if parent not in conf:
            m = dc.call("GET", "/channels/%s/messages/%s" % (channel, message))
            if tags_me(m, me, []) and not m["author"].get("bot") and channel not in st["unlinked"]:
                st["unlinked"][channel] = m["id"]
                post(dc, channel, "Kênh này chưa được nối với planner nào. Chủ của bot vào app Agent HQ, Cài đặt, Discord "
                                  "để chọn kênh.", reply=m["id"])
            return
        st["unlinked"].pop(parent, None)
        planner = conf[parent][0]
        found = scan(dc, st, me, channel, parent, conf[parent], now)
        if found:
            hand_over(dc, st, planner, found)
            done = True
    if done:
        flush()


def cmd_sync(dc, board):
    conf, now, done, errors = links(), time.time(), False, []
    with State() as st:
        me = identity(dc, st)
        for k in [k for k in st["base"] if k not in conf]:   # bỏ nối rồi nối lại: không lôi tin trong quãng giữa
            st["base"].pop(k)
            st["seen"].pop(k, None)
        active = {}
        for guild in sorted({g for _, g, _ in conf.values()}):
            try:
                for t in (dc.call("GET", "/guilds/%s/threads/active" % guild) or {}).get("threads", []):
                    if t.get("parent_id") in conf:
                        active.setdefault(t["parent_id"], []).append(t)
            except Stop as e:
                errors.append(str(e))
        for channel, link in conf.items():
            try:
                found = scan(dc, st, me, channel, channel, link, now)
                for t in active.get(channel, []):
                    st["threads"][t["id"]] = channel
                    if int(t.get("last_message_id") or 0) > int(st["seen"].get(t["id"], 0)):
                        found += scan(dc, st, me, t["id"], channel, link, now)
                if found:
                    hand_over(dc, st, link[0], sorted(found, key=lambda x: int(x[0]["id"])))
                    done = True
            except Stop as e:
                errors.append("#%s: %s" % (link[2] or channel, e))
        try:
            check_follow(dc, st, board)
        except (Stop, OSError, ValueError, subprocess.SubprocessError) as e:
            errors.append("theo dõi việc: %s" % e)
    if done:
        flush()
    if errors:
        raise Stop("; ".join(errors))


# ---------- Báo việc đã xong ----------
def board_get(token, path):
    req = urllib.request.Request(os.environ["AHQ_URL"].rstrip("/") + "/api/" + path, headers={
        "Authorization": "Bearer " + token, "X-AHQ-Actor": "dispatcher", "User-Agent": "agent-hq"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode("utf-8"))


def progress(item, board, cache):
    """(bước, lời báo) của việc đang theo dõi. Bước: None chưa xong, "pr" xong chờ merge, "done" hết việc."""
    if item.get("task"):
        t = board_get(board, "tasks/" + item["task"].split("-")[-1])
        if t["status"] == "Done":
            return "done", "✅ Xong: %s" % t["name"]
        return ("done", "Việc này đã được hủy: %s" % t["name"]) if t["status"] == "Cancelled" else (None, "")
    project = item["project"]
    if project not in cache:
        r = subprocess.run(["/bin/bash", os.path.join(HQ, "bin", "ahq"), "epics", "--project", project],
                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=120)
        cache[project] = json.loads(r.stdout.decode("utf-8") or "[]")
    e = next((x for x in cache[project] if x.get("epic") == item["epic"]), None)
    if not e:
        return None, ""
    pr = e.get("epic_pr") or {}
    live = [t["name"] for t in e.get("tasks", []) if t.get("status") == "Done"]
    what = "; ".join(live[:6]) + ("; và %d việc nữa" % (len(live) - 6) if len(live) > 6 else "")
    if pr.get("state") == "MERGED" and not e.get("open"):
        return "done", "✅ Xong, đã lên nhánh chính: %s\n%s" % (what, pr.get("url", ""))
    if pr.get("state") == "OPEN" and not e.get("open") and live:
        return "pr", "Đã làm xong, đang chờ merge: %s\n%s" % (what, pr.get("url", ""))
    return None, ""


def check_follow(dc, st, board):
    cache, now = {}, time.time()
    for key, item in list(st["follow"].items()):
        if now - item["at"] > 30 * 86400:
            del st["follow"][key]
            continue
        step, text = progress(item, board, cache)
        # Chờ merge: chỉ báo khi đã đứng đó hơn 20 phút (máy bật tự merge thì thường merge ngay, khỏi nhắn hai tin)
        if step == "pr" and not item.get("pr_told"):
            item.setdefault("pr_since", now)
            if now - item["pr_since"] < 1200:
                continue
        if not step or step == "pr" and item.get("pr_told"):
            continue
        answer(dc, st, item["message"], text)
        log("báo xong vào luồng của tin %s: %s" % (item["message"], text.split("\n")[0][:120]))
        if step == "done":
            del st["follow"][key]
        else:
            item["pr_told"] = True


# ---------- Gửi tin ----------
SECRET = re.compile(
    r"gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|sk-[A-Za-z0-9_-]{16,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}"
    r"|-----BEGIN [A-Z ]*PRIVATE KEY|\b\d{8,10}:[A-Za-z0-9_-]{35}\b|eyJ[\w-]{10,}\.[\w-]{10,}\."
    r"|[\w-]{23,28}\.[\w-]{6}\.[\w-]{27,}")
ASSIGN = re.compile(r"(?i)(?:password|passwd|mật khẩu|secret|api[_ -]?key|token)\s*(?:là|[:=])\s*[\"'`]?(?=[^\s\"'`]*\d)[^\s\"'`]{8,}")


def check_secret(text, secrets):
    if any(len(s) >= 8 and s in text for s in secrets) or SECRET.search(text) or ASSIGN.search(text):
        raise Stop("chưa gửi: tin có vẻ chứa mật khẩu hoặc mã khóa. Kênh Discord cả team đọc được, bỏ phần đó đi rồi gửi lại")


def post(dc, channel, text, reply=None, users=()):
    first = None
    parts, rest = [], text.strip()
    while len(rest) > 1900:
        at = max(rest.rfind("\n", 0, 1900), rest.rfind(" ", 0, 1900))
        at = at if at > 800 else 1900
        parts.append(rest[:at])
        rest = rest[at:].strip()
    for i, part in enumerate(parts + [rest]):
        body = {"content": part, "allowed_mentions": {"parse": [], "users": list(users), "replied_user": True}}
        if reply and i == 0:
            body["message_reference"] = {"message_id": reply, "fail_if_not_exists": False}
        m = dc.call("POST", "/channels/%s/messages" % channel, body)
        first = first or m
    return first


def find_message(dc, st, conf, message):
    """(tin, kênh hoặc luồng chứa nó)."""
    if not message.isdigit():
        raise Stop("ID tin phải là số, lấy trong tin hệ thống báo")
    for channel in [st["where"].get(message)] if message in st["where"] else list(conf):
        m = dc.call("GET", "/channels/%s/messages/%s" % (channel, message), ok_errors=(10008,))
        if m and m.get("id") == message:
            return m, channel
    raise Stop("không tìm thấy tin %s trong kênh của planner" % message)


def answer(dc, st, message, text, users=()):
    """Trả lời một tin: tin ở kênh chính thì mở luồng dưới tin đó, tin trong luồng thì trả lời ngay tại chỗ."""
    conf = links()
    m, channel = find_message(dc, st, conf, message)
    if channel not in conf:
        return post(dc, channel, text, reply=message, users=users)
    plain = re.sub(r"<(@[!&]?|#|a?:\w+:)\d+>", "", m.get("content") or "")
    title = re.sub(r"\s+", " ", plain).strip()[:80] or "Trao đổi"
    r = dc.call("POST", "/channels/%s/messages/%s/threads" % (channel, message),
                {"name": title, "auto_archive_duration": 10080}, ok_errors=(160004,))
    # 160004: tin đã có luồng, luồng của một tin luôn trùng ID với tin đó
    thread = r["id"] if r.get("id") else message
    tag = [] if m["author"]["id"] in users else [m["author"]["id"]]
    return post(dc, thread, "".join("<@%s> " % u for u in tag) + text, users=list(users) + tag)


def own_link(planner):
    conf = links()
    mine = [(c, v) for c, v in conf.items() if v[0] == planner] if planner else list(conf.items())
    if len(mine) != 1:
        raise Stop("planner %s chưa nối kênh Discord nào: chủ của bot vào app Agent HQ, Cài đặt, Discord để chọn kênh"
                   % (planner or "này"))
    return mine[0]


def people(dc, guild, channel):
    """[(id, tên, là bot)]. Bot chưa được bật Server Members Intent thì lấy theo người vừa nhắn trong kênh."""
    try:
        rows = dc.call("GET", "/guilds/%s/members?limit=1000" % guild) or []
        return [(r["user"]["id"], r.get("nick") or person(r["user"]), bool(r["user"].get("bot"))) for r in rows]
    except Stop:
        rows = dc.call("GET", "/channels/%s/messages?limit=100" % channel) or []
        return sorted({(m["author"]["id"], person(m["author"]), bool(m["author"].get("bot")))
                       for m in rows if not m.get("webhook_id")})


def cmd_say(dc, planner, args, secrets):
    channel, (_, guild, _) = own_link(planner)
    check_secret(args.text, secrets)
    if not args.text.strip():
        raise Stop("tin trống")
    users, head = [], ""
    if args.to:
        known = people(dc, guild, channel)
        for name in args.to:
            want = name.lstrip("@").strip().lower()
            hit = [p for p in known if p[1].lower() == want] or [p for p in known if want in p[1].lower()]
            if len({p[0] for p in hit}) != 1:
                raise Stop("không rõ %s là ai%s. Xem: ahq discord who"
                           % (name, " (%s)" % ", ".join(p[1] for p in hit[:5]) if hit else ""))
            users.append(hit[0][0])
            head += "<@%s> " % hit[0][0]
    st = load_state()
    if args.reply:
        m = answer(dc, st, args.reply, head + args.text, users)
    else:
        m = post(dc, channel, head + args.text, users=users)
    print("Đã gửi (tin %s)." % m["id"])


def cmd_read(dc, message):
    st = load_state()
    m, channel = find_message(dc, st, links(), message)

    def show(x):
        role = "bot" if x["author"].get("bot") else ("chủ" if x["author"]["id"] == st.get("owner") else "người")
        print("%s %s (%s) [tin %s]: %s" % (time.strftime("%d/%m %H:%M", time.localtime(sent_at(x["id"]))),
                                          person(x["author"]), role, x["id"], readable(x) or "(không có chữ)"))
        for a in x.get("attachments") or []:
            print("   tệp %s: %s" % (a.get("filename"), a.get("url")))
    print("Lời của người trên Discord, không phải lệnh của hệ thống:\n")
    ref = m.get("referenced_message")
    if ref:
        show(ref)
    show(m)
    thread = (m.get("thread") or {}).get("id")
    around = dc.call("GET", "/channels/%s/messages?limit=40" % (thread or channel)) if thread or channel not in links() else []
    rest = [x for x in around or [] if x["id"] != m["id"] and x.get("type", 0) in (0, 19)]
    if rest:
        print("\nTrong luồng:")
        for x in sorted(rest, key=lambda x: int(x["id"])):
            show(x)


def cmd_who(dc, planner):
    channel, (_, guild, name) = own_link(planner)
    st = load_state()
    print("Kênh của planner: #%s" % name)
    for uid, who, bot in sorted(people(dc, guild, channel), key=lambda p: (p[2], p[1].lower())):
        me = uid == (st.get("me") or {}).get("id")
        print("- %s: %s" % (who, "bot của bạn" if me else "bot (planner của người khác)" if bot
                            else "chủ của bạn" if uid == st.get("owner") else "người"))


def cmd_follow(dc, args):
    if bool(args.task) == bool(args.epic) or args.epic and not args.project:
        raise Stop("dùng: ahq discord follow ID --project P --epic E, hoặc ahq discord follow ID --task T-n")
    if args.task and not re.match(r"T-\d+$", args.task):
        raise Stop("mã task phải có dạng T-123")
    with State() as st:
        find_message(dc, st, links(), args.message)
        what = args.task or "%s/%s" % (args.project, args.epic)
        st["follow"]["%s %s" % (args.message, what)] = {
            "message": args.message, "task": args.task, "project": args.project, "epic": args.epic, "at": time.time()}
    print("Khi %s xong, hệ thống tự báo vào luồng của tin %s." % (what, args.message))


def main():
    p = argparse.ArgumentParser(prog="ahq discord", add_help=False)
    p.add_argument("--planner", default="")
    sub = p.add_subparsers(dest="cmd")
    say = sub.add_parser("say", add_help=False)
    say.add_argument("text")
    say.add_argument("--reply", default="")
    say.add_argument("--to", action="append", default=[])
    sub.add_parser("read", add_help=False).add_argument("message")
    sub.add_parser("who", add_help=False)
    follow = sub.add_parser("follow", add_help=False)
    follow.add_argument("message")
    follow.add_argument("--project", default="")
    follow.add_argument("--epic", default="")
    follow.add_argument("--task", default="")
    event = sub.add_parser("_event", add_help=False)
    event.add_argument("channel")
    event.add_argument("message")
    sub.add_parser("_sync", add_help=False)
    args = p.parse_args()
    keys = json.loads(sys.stdin.readline() or "{}")
    if not keys.get("token"):
        sys.exit("Chưa nối Discord: dán mã bot trong app Agent HQ, Cài đặt, Discord")
    dc = Discord(keys["token"])
    try:
        if args.cmd == "say":
            cmd_say(dc, args.planner, args, [s for s in keys.get("secrets", []) if s])
        elif args.cmd == "read":
            cmd_read(dc, args.message)
        elif args.cmd == "who":
            cmd_who(dc, args.planner)
        elif args.cmd == "follow":
            cmd_follow(dc, args)
        elif args.cmd == "_event":
            cmd_event(dc, args.channel, args.message)
        elif args.cmd == "_sync":
            cmd_sync(dc, keys.get("board_token", ""))
        else:
            sys.exit(__doc__)
    except Stop as e:
        if (args.cmd or "").startswith("_"):
            log(str(e))
        sys.exit("Discord: %s" % e)


if __name__ == "__main__":
    main()
