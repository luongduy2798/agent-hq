import assert from "node:assert/strict";
import test from "node:test";
import { ORIGIN, PASSWORD, agent, makeEnv, raw } from "./helpers";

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
  assert.equal(a.body.key, "T-1");
  assert.equal(a.body.status, "Backlog");
  const b = await agent(env, "POST", "/api/tasks", {
    name: "B",
    blocked_by: "T-1",
  });
  assert.equal(b.body.status, "Waiting");
  assert.deepEqual(b.body.blocked_by, [1]);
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
    {},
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
