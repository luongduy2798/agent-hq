import assert from "node:assert/strict";
import test from "node:test";
import { ORIGIN, PASSWORD, agent, makeEnv, raw } from "./helpers";
import { handleRequest } from "../server/index";
import { exec, type Env } from "../server/types";

test("health needs no auth; api needs token or session", async () => {
  const env = await makeEnv();
  assert.equal((await raw(env, "/healthz")).status, 200);
  assert.equal((await raw(env, "/api/tasks")).status, 401);
  const wrong = await raw(env, "/api/tasks", {
    headers: { Authorization: "Bearer nope" },
  });
  assert.equal(wrong.status, 401);
  assert.equal((await agent(env, "GET", "/api/tasks")).status, 200);
});

test("create defaults: Backlog alone, Waiting with blockers", async () => {
  const env = await makeEnv();
  const a = await agent(env, "POST", "/api/tasks", {
    name: "A",
    project: "app",
    spec: "do A",
  });
  assert.equal(a.status, 201);
  assert.equal(a.body.key, "APP-1");
  assert.equal(a.body.status, "Backlog");
  const b = await agent(env, "POST", "/api/tasks", {
    name: "B",
    blocked_by: "app-1",
  });
  assert.equal(b.body.status, "Waiting");
  assert.equal(b.body.key, "T-2"); // không thuộc dự án nào thì không có tiền tố
  assert.deepEqual(b.body.blocked_by, [1]);
  assert.deepEqual(b.body.blocked_by_keys, ["APP-1"]);
  assert.equal(b.body.deps_done, false);
  const ready = await agent(env, "POST", "/api/tasks", {
    name: "C",
    status: "Ready",
    model: "sonnet",
  });
  assert.equal(ready.body.status, "Ready");
  assert.deepEqual((await agent(env, "GET", "/api/projects")).body, ["app"]);
});

test("deps_done follows blocker status; cycles rejected", async () => {
  const env = await makeEnv();
  await agent(env, "POST", "/api/tasks", { name: "A", status: "Ready" });
  await agent(env, "POST", "/api/tasks", { name: "B", blocked_by: [1] });
  await agent(env, "PATCH", "/api/tasks/1", { status: "Done" });
  const waiting = await agent(env, "GET", "/api/tasks?status=Waiting");
  assert.equal(waiting.body.length, 1);
  assert.equal(waiting.body[0].deps_done, true);
  const cycle = await agent(env, "PATCH", "/api/tasks/1", { blocked_by: [2] });
  assert.equal(cycle.status, 400);
  assert.equal(cycle.body.error, "dependency_cycle");
  const missing = await agent(env, "PATCH", "/api/tasks/2", {
    blocked_by: [99],
  });
  assert.equal(missing.status, 404);
  // The next free id (3) must not count as an existing blocker of the new task.
  const future = await agent(env, "POST", "/api/tasks", {
    name: "C",
    blocked_by: "T-3",
  });
  assert.equal(future.status, 404);
  assert.equal(future.body.error, "task_not_found");
  assert.equal((await agent(env, "GET", "/api/tasks")).body.length, 2);
});

test("expect_status guards claims", async () => {
  const env = await makeEnv();
  await agent(env, "POST", "/api/tasks", { name: "A", status: "Ready" });
  const claim = { status: "In progress", expect_status: "Ready" };
  assert.equal(
    (await agent(env, "PATCH", "/api/tasks/T-1", claim)).status,
    200,
  );
  const again = await agent(env, "PATCH", "/api/tasks/T-1", claim);
  assert.equal(again.status, 409);
  assert.equal(again.body.error, "status_conflict");
});

test("question sets question_at and resets escalated; events recorded", async () => {
  const env = await makeEnv();
  await agent(env, "POST", "/api/tasks", { name: "A", status: "Ready" });
  await agent(env, "PATCH", "/api/tasks/1", { escalated: true });
  const asked = await agent(
    env,
    "PATCH",
    "/api/tasks/1",
    { question: "Which DB?", status: "Needs approval" },
    "worker",
  );
  assert.ok(asked.body.question_at);
  assert.equal(asked.body.escalated, false);
  await agent(env, "PATCH", "/api/tasks/1", {
    answer: "Postgres",
    status: "Resume",
    model: "opus",
  });
  const events = (await agent(env, "GET", "/api/tasks/1/events")).body;
  const kinds = events.map((e: any) => `${e.actor}:${e.kind}`);
  assert.ok(kinds.includes("worker:question"));
  assert.ok(kinds.includes("planner:answer"));
  assert.ok(kinds.includes("planner:status"));
  const list = await agent(env, "GET", "/api/tasks?open=1");
  assert.equal(list.body[0].model, "opus");
});

test("run stats accumulate atomically", async () => {
  const env = await makeEnv();
  await agent(env, "POST", "/api/tasks", { name: "A" });
  await agent(env, "POST", "/api/tasks/1/run", { cost: 0.12345, turns: 10 });
  const second = await agent(env, "POST", "/api/tasks/1/run", {
    cost: 0.5,
    turns: 3,
  });
  assert.equal(second.body.attempts, 2);
  assert.equal(second.body.turns, 13);
  assert.equal(second.body.cost_usd, 0.6235);
  const bad = await agent(env, "POST", "/api/tasks/1/run", { cost: -1 });
  assert.equal(bad.status, 400);
});

test("validation rejects unknown enums and bad ids", async () => {
  const env = await makeEnv();
  const codex = await agent(env, "POST", "/api/tasks", { name: "C", model: "codex", effort: "max" });
  assert.equal(codex.status, 201);
  assert.equal(codex.body.model, "codex");
  assert.equal(
    (await agent(env, "POST", "/api/tasks", { name: "A", model: "gpt" }))
      .status,
    400,
  );
  assert.equal(
    (await agent(env, "POST", "/api/tasks", { name: "" })).status,
    400,
  );
  assert.equal((await agent(env, "GET", "/api/tasks/abc")).status, 400);
  assert.equal((await agent(env, "GET", "/api/tasks/7")).status, 404);
  assert.equal((await agent(env, "GET", "/api/tasks?status=Nope")).status, 400);
});

test("browser login: origin, csrf, session", async () => {
  const env = await makeEnv();
  const bad = await raw(env, "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ password: "wrong" }),
  });
  assert.equal(bad.status, 401);
  const noOrigin = await raw(env, "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: PASSWORD }),
  });
  assert.equal(noOrigin.status, 403);
  const ok = await raw(env, "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ password: PASSWORD }),
  });
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get("Set-Cookie")!.split(";")[0];
  const csrf = ok.body.csrf;
  const read = await raw(env, "/api/tasks", { headers: { Cookie: cookie } });
  assert.equal(read.status, 200);
  const create = (token: string) =>
    raw(env, "/api/tasks", {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: ORIGIN,
        "Content-Type": "application/json",
        "X-CSRF-Token": token,
      },
      body: JSON.stringify({ name: "from web" }),
    });
  assert.equal((await create("bad")).status, 403);
  const created = await create(csrf);
  assert.equal(created.status, 201);
  const events = (await agent(env, "GET", "/api/tasks/1/events")).body;
  assert.equal(events[0].actor, "web");
});

test("login is rate limited per client", async () => {
  const env = await makeEnv();
  let last = 0;
  for (let i = 0; i < 9; i++)
    last = (
      await raw(env, "/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: ORIGIN },
        body: JSON.stringify({ password: "wrong" }),
      })
    ).status;
  assert.equal(last, 429);
});

test("dispatcher runs: next scheduled run, validation, web is read-only", async () => {
  const env = await makeEnv();
  const empty = await agent(env, "GET", "/api/dispatcher");
  assert.equal(empty.status, 200);
  assert.equal(empty.body.next_at, null);
  assert.equal(
    (await agent(env, "POST", "/api/dispatcher/runs", { trigger: "x", interval: 120 })).status,
    400,
  );
  assert.equal(
    (await agent(env, "POST", "/api/dispatcher/runs", { trigger: "kick", interval: 5 })).status,
    400,
  );
  const scheduled = await agent(env, "POST", "/api/dispatcher/runs", {
    trigger: "schedule",
    interval: 120,
  }, "dispatcher");
  assert.equal(scheduled.status, 201);
  const at = Date.parse(scheduled.body.last_scheduled_at);
  assert.equal(Date.parse(scheduled.body.next_at) - at, 120000);
  // A kick in between does not move the next scheduled run
  const kick = await agent(env, "POST", "/api/dispatcher/runs", { trigger: "kick", interval: 120 }, "dispatcher");
  assert.equal(kick.body.last_trigger, "kick");
  assert.equal(Date.parse(kick.body.next_at) - at, 120000);
  assert.deepEqual(kick.body.recent.map((r: { trigger: string }) => r.trigger), ["kick", "schedule"]);
  assert.equal(kick.body.paused, false);
  const paused = await agent(env, "POST", "/api/dispatcher/runs", { trigger: "schedule", interval: 120, paused: true }, "dispatcher");
  assert.equal(paused.body.paused, true);
  assert.deepEqual(paused.body.alerts, []);
  const alerted = await agent(env, "POST", "/api/dispatcher/runs", { trigger: "schedule", interval: 120, alerts: ["Claude hết đăng nhập"] }, "dispatcher");
  assert.deepEqual(alerted.body.alerts, ["Claude hết đăng nhập"]);
  assert.equal(
    (await agent(env, "POST", "/api/dispatcher/runs", { trigger: "kick", interval: 120, alerts: "x" })).status,
    400,
  );
  // The next run without alerts clears them
  assert.deepEqual((await agent(env, "POST", "/api/dispatcher/runs", { trigger: "schedule", interval: 120 }, "dispatcher")).body.alerts, []);
  assert.equal(
    (await agent(env, "POST", "/api/dispatcher/runs", { trigger: "kick", interval: 120, paused: "yes" })).status,
    400,
  );

  const login = await raw(env, "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ password: PASSWORD }),
  });
  const cookie = login.headers.get("Set-Cookie")!.split(";")[0];
  const read = await raw(env, "/api/dispatcher", { headers: { Cookie: cookie } });
  assert.equal(read.status, 200);
  const write = await raw(env, "/api/dispatcher/runs", {
    method: "POST",
    headers: {
      Cookie: cookie,
      Origin: ORIGIN,
      "Content-Type": "application/json",
      "X-CSRF-Token": login.body.csrf,
    },
    body: JSON.stringify({ trigger: "app", interval: 120 }),
  });
  assert.equal(write.status, 403);
});

test("delete project: refuses busy, cancels or deletes tasks, web is forbidden", async () => {
  const env = await makeEnv();
  await agent(env, "PUT", "/api/projects", { names: ["app", "old"] });
  const a = await agent(env, "POST", "/api/tasks", { name: "A", project: "old", spec: "x" });
  const b = await agent(env, "POST", "/api/tasks", { name: "B", project: "old", spec: "x" });
  await agent(env, "POST", "/api/tasks", { name: "C", project: "app", spec: "x" });
  await agent(env, "PATCH", `/api/tasks/${a.body.id}`, { status: "In progress" });
  const busy = await agent(env, "DELETE", "/api/projects/old?tasks=cancel");
  assert.equal(busy.status, 409);
  assert.match(busy.body.error, /project_busy: OLD-1$/);
  assert.equal((await agent(env, "DELETE", "/api/projects/old?tasks=maybe")).status, 400);
  await agent(env, "PATCH", `/api/tasks/${a.body.id}`, { status: "Done" });

  const cancel = await agent(env, "DELETE", "/api/projects/old?tasks=cancel");
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.cancelled, 1);
  assert.equal((await agent(env, "GET", `/api/tasks/${b.body.id}`)).body.status, "Cancelled");
  // Tasks kept for reference still list the project
  assert.deepEqual(cancel.body.projects, ["app", "old"]);

  const del = await agent(env, "DELETE", "/api/projects/old?tasks=delete");
  assert.equal(del.body.deleted, 2);
  assert.deepEqual(del.body.projects, ["app"]);
  assert.equal((await agent(env, "GET", `/api/tasks/${a.body.id}`)).status, 404);
  assert.equal((await agent(env, "GET", "/api/tasks?project=app")).body.length, 1);

  const login = await raw(env, "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ password: PASSWORD }),
  });
  const cookie = login.headers.get("Set-Cookie")!.split(";")[0];
  const csrf = login.body.csrf;
  const web = await raw(env, "/api/projects/app?tasks=delete", {
    method: "DELETE",
    headers: { Cookie: cookie, Origin: ORIGIN, "X-CSRF-Token": csrf },
  });
  assert.equal(web.status, 403);
});

test("model planner: no new cards, old ones can only be closed or handed to a worker", async () => {
  const env = await makeEnv();
  const refused = await agent(env, "POST", "/api/tasks", { name: "P", model: "planner" });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, "planner_model_removed");
  const task = await agent(env, "POST", "/api/tasks", { name: "W", model: "sonnet", effort: "low" });
  const url = `/api/tasks/${task.body.id}`;
  assert.equal((await agent(env, "PATCH", url, { model: "planner" })).body.error, "planner_model_removed");
  // Thẻ planner có từ trước
  exec(env, "UPDATE tasks SET model='planner',effort='' WHERE id=?", task.body.id);
  for (const status of ["Waiting", "Ready", "Resume"])
    assert.equal((await agent(env, "PATCH", url, { status })).body.error, "planner_task");
  assert.equal((await agent(env, "PATCH", url, { name: "W2" })).status, 200);
  const given = await agent(env, "PATCH", url, { model: "sonnet", effort: "medium", status: "Ready" });
  assert.equal(given.status, 200);
  assert.equal(given.body.effort, "medium");
});

test("models: codex/<model>, xhigh/ultra, run_model, list from the Mac, web is read-only", async () => {
  const env = await makeEnv();
  const task = await agent(env, "POST", "/api/tasks", { name: "C", model: "codex/gpt-6.2-sol", effort: "ultra" });
  assert.equal(task.status, 201);
  assert.equal(task.body.model, "codex/gpt-6.2-sol");
  assert.equal(task.body.effort, "ultra");
  assert.equal((await agent(env, "POST", "/api/tasks", { name: "X", model: "sonnet", effort: "xhigh" })).status, 201);
  for (const model of ["codex/", "codex/a b", "gpt-5"])
    assert.equal((await agent(env, "POST", "/api/tasks", { name: "X", model })).status, 400);

  // Worker ghi model thật; lần chạy không gửi model thì giữ giá trị cũ
  const id = task.body.id;
  assert.equal((await agent(env, "POST", `/api/tasks/${id}/run`, { cost: 0, turns: 3, model: "gpt-6.2-sol" })).body.run_model, "gpt-6.2-sol");
  assert.equal((await agent(env, "POST", `/api/tasks/${id}/run`, { cost: 0, turns: 1 })).body.run_model, "gpt-6.2-sol");
  assert.equal((await agent(env, "POST", `/api/tasks/${id}/run`, { model: "bad model" })).status, 400);

  assert.deepEqual((await agent(env, "GET", "/api/models")).body, { codex: [], codex_default: "", claude: {}, updated_at: null });
  const saved = await agent(env, "PUT", "/api/models", {
    codex: [
      { slug: "gpt-6.2-sol", name: "GPT-6.2-Sol", efforts: ["low", "high", "xhigh"] },
      { slug: "gpt-5.5" },
    ],
    codex_default: "gpt-6.2-sol",
    claude: { sonnet: "claude-sonnet-5-5", other: "x" },
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.codex[1], { slug: "gpt-5.5", name: "gpt-5.5", desc: "", efforts: [] });
  assert.equal(saved.body.codex_default, "gpt-6.2-sol");
  assert.deepEqual(saved.body.claude, { sonnet: "claude-sonnet-5-5" });
  assert.equal((await agent(env, "PUT", "/api/models", { codex: [{ slug: "bad slug" }] })).status, 400);
  assert.equal((await agent(env, "PUT", "/api/models", { claude: { opus: "bad id" } })).status, 400);

  const login = await raw(env, "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ password: PASSWORD }),
  });
  const cookie = login.headers.get("Set-Cookie")!.split(";")[0];
  const read = await raw(env, "/api/models", { headers: { Cookie: cookie } });
  assert.equal(read.body.codex.length, 2);
  const write = await raw(env, "/api/models", {
    method: "PUT",
    headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json", "X-CSRF-Token": login.body.csrf },
    body: JSON.stringify({ codex: [] }),
  });
  assert.equal(write.status, 403);
});

test("groups: list from the Mac replaces the old one, web is read-only", async () => {
  const env = await makeEnv();
  assert.deepEqual((await agent(env, "GET", "/api/groups")).body, []);
  const saved = await agent(env, "PUT", "/api/groups", {
    groups: [{ name: "shop", projects: ["shop-app", "shop-server"] }],
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body, [{ name: "shop", projects: ["shop-app", "shop-server"] }]);
  assert.equal((await agent(env, "PUT", "/api/groups", { groups: [{ name: "x", projects: ["a"] }] })).status, 400);
  assert.equal((await agent(env, "PUT", "/api/groups", { groups: [{ name: "bad name", projects: ["a", "b"] }] })).status, 400);
  assert.equal(
    (await agent(env, "PUT", "/api/groups", { groups: [{ name: "g", projects: ["a", "b"] }, { name: "g", projects: ["c", "d"] }] })).status,
    400,
  );
  assert.deepEqual((await agent(env, "PUT", "/api/groups", { groups: [] })).body, []);
  const login = await raw(env, "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ password: PASSWORD }),
  });
  const cookie = login.headers.get("Set-Cookie")!.split(";")[0];
  assert.equal((await raw(env, "/api/groups", { headers: { Cookie: cookie } })).status, 200);
  const write = await raw(env, "/api/groups", {
    method: "PUT",
    headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json", "X-CSRF-Token": login.body.csrf },
    body: JSON.stringify({ groups: [] }),
  });
  assert.equal(write.status, 403);
});

const plain = (env: Env, path: string, init: RequestInit = {}) =>
  handleRequest(new Request(`${ORIGIN}${path}`, init), env, {});

test("app login link: chỉ khi bật, cần token, dùng một lần", async () => {
  const off = await makeEnv();
  assert.equal((await agent(off, "POST", "/api/app-login")).status, 404);
  const env = await makeEnv({ APP_LOGIN: "1" });
  assert.equal(
    (
      await plain(env, "/api/app-login", {
        method: "POST",
        headers: { Origin: ORIGIN },
      })
    ).status,
    401,
  );
  const link = await agent(env, "POST", "/api/app-login");
  const first = await plain(env, link.body.path);
  assert.equal(first.status, 302);
  const cookie = first.headers.get("Set-Cookie")!.split(";")[0];
  assert.equal(
    (await plain(env, "/api/session", { headers: { Cookie: cookie } })).status,
    200,
  );
  assert.equal((await plain(env, link.body.path)).status, 401);
  assert.equal((await plain(off, link.body.path)).status, 200); // tắt: trả trang web như mọi đường dẫn khác
});
