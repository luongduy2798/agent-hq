import assert from "node:assert/strict";
import test from "node:test";
import { exec, type Env } from "../server/types";
import { suggestPrefix } from "../server/keys";
import { ORIGIN, PASSWORD, agent, makeEnv, raw } from "./helpers";

const add = async (env: Env, project: string, extra = {}) =>
  (await agent(env, "POST", "/api/tasks", { name: "x", project, ...extra })).body.key as string;
const prefixes = async (env: Env) =>
  Object.fromEntries((await agent(env, "GET", "/api/prefixes")).body.map((p: any) => [p.planner, p.prefix]));

test("gợi ý tiền tố: chữ đầu, trùng thì thêm chữ, hết chữ thì gắn số", () => {
  const taken = new Set<string>();
  const take = (name: string) => {
    const prefix = suggestPrefix(name, taken);
    taken.add(prefix);
    return prefix;
  };
  assert.equal(take("team-kanban"), "TK");
  assert.equal(take("todo-kit"), "TKI");
  assert.equal(take("tool-kiosk"), "TKIO");
  assert.equal(take("t-k"), "TK2");
  assert.equal(take("twa-moodlab-mobile"), "TMM");
  assert.equal(take("shop"), "SHO");
  assert.equal(take("shoe"), "SHOE");
  assert.equal(take("shoes"), "SHO2");
  assert.equal(take("a"), "A2");
  assert.equal(take("123"), "DA");
  assert.equal(take("3d_game"), "DG");
  assert.equal(take("epic"), "EPI");
  assert.equal(take("prs"), "PRS2");
  assert.equal(take("a-b-c-d-e-f"), "ABCD");
  for (let i = 0; i < 900; i++) assert.match(take("a-b"), /^[A-Z][A-Z0-9]{1,3}$/);
  assert.equal(taken.size, 14 + 900);
});

test("mỗi planner đếm riêng từ 1, dự án chung planner đếm chung, tra được bằng mọi kiểu mã", async () => {
  const env = await makeEnv();
  await agent(env, "PUT", "/api/projects", { names: ["shop-app", "shop-server", "solo"] });
  await agent(env, "PUT", "/api/groups", { groups: [{ name: "shop", projects: ["shop-app", "shop-server"] }] });
  assert.deepEqual(await prefixes(env), { shop: "SHO", solo: "SOL" });
  assert.equal(await add(env, "shop-app"), "SHO-1");
  assert.equal(await add(env, "solo"), "SOL-1");
  assert.equal(await add(env, "shop-server", { blocked_by: "SHO-1,sol-1,T-1" }), "SHO-2");
  const two = (await agent(env, "GET", "/api/tasks/sho-2")).body;
  assert.equal(two.id, 3);
  assert.deepEqual(two.blocked_by, [1, 2]);
  assert.deepEqual(two.blocked_by_keys, ["SHO-1", "SOL-1"]);
  for (const id of ["3", "T-3", "SHO-2", "SHO-02"])
    assert.equal((await agent(env, "GET", `/api/tasks/${id}`)).body.key, "SHO-2");
  assert.equal((await agent(env, "PATCH", "/api/tasks/SHO-2", { status: "Ready" })).body.status, "Ready");
  assert.equal((await agent(env, "GET", "/api/tasks/SHO-9")).status, 404);
  assert.equal((await agent(env, "GET", "/api/tasks/SHOPS-1")).status, 400);
  // Xóa task cuối thì số đó không cấp lại
  await agent(env, "DELETE", "/api/tasks/SHO-2");
  assert.equal(await add(env, "shop-app"), "SHO-3");
});

test("task cũ giữ mã T-, không ai chen được vào số đó", async () => {
  const env = await makeEnv();
  exec(env, "INSERT INTO tasks (id,project,name,created_at,updated_at) VALUES (1201,'app','cũ','x','x')");
  assert.equal((await agent(env, "GET", "/api/tasks/T-1201")).body.key, "T-1201");
  assert.equal(await add(env, "app", { blocked_by: "T-1201" }), "APP-1");
  const all = (await agent(env, "GET", "/api/tasks")).body;
  assert.deepEqual(all.map((t: any) => [t.id, t.key]), [[1201, "T-1201"], [1202, "APP-1"]]);
  assert.deepEqual(all[1].blocked_by_keys, ["T-1201"]);
  assert.equal((await agent(env, "PUT", "/api/prefixes/app", { prefix: "T" })).status, 400);
});

test("đổi tiền tố: chỉ task mới, không trùng planner khác, quay lại thì đếm tiếp", async () => {
  const env = await makeEnv();
  await agent(env, "PUT", "/api/projects", { names: ["team-kanban", "todo-kit"] });
  // Chưa có task nào mà todo-kit tạo trước: vẫn đúng chữ đã hiện trong app
  assert.deepEqual(await prefixes(env), { "team-kanban": "TK", "todo-kit": "TKI" });
  assert.equal((await agent(env, "GET", "/api/prefixes?for=tool-kiosk")).body[2].prefix, "TKIO");
  assert.equal(await add(env, "todo-kit"), "TKI-1");
  assert.equal(await add(env, "team-kanban"), "TK-1");
  const put = (planner: string, prefix: unknown) => agent(env, "PUT", `/api/prefixes/${planner}`, { prefix });
  const clash = await put("todo-kit", "tk");
  assert.equal(clash.status, 409);
  assert.equal(clash.body.error, "prefix_taken: team-kanban");
  for (const bad of ["", "A", "ABCDE", "1AB", "A-B", "EPIC", 5, null]) assert.equal((await put("todo-kit", bad)).status, 400);
  assert.equal((await put("team-kanban", "hq")).status, 200);
  assert.equal(await add(env, "team-kanban"), "HQ-1");
  assert.equal((await agent(env, "GET", "/api/tasks/TK-1")).body.project, "team-kanban");
  assert.equal((await put("todo-kit", "TK")).status, 409); // TK đã có task, không cấp lại
  await put("team-kanban", "TK");
  assert.equal(await add(env, "team-kanban"), "TK-2");
  await put("team-kanban", "HQ");
  assert.equal(await add(env, "team-kanban"), "HQ-2");
  // Đặt rồi đổi khi chưa có task nào: chữ cũ trả lại
  await put("todo-kit", "ABC");
  await put("todo-kit", "ABD");
  assert.equal((await put("team-kanban", "ABC")).status, 200);
  assert.deepEqual(await prefixes(env), { "team-kanban": "ABC", "todo-kit": "ABD" });
});

test("chỉ app và ahq đổi được tiền tố", async () => {
  const env = await makeEnv();
  assert.equal((await raw(env, "/api/prefixes")).status, 401);
  const login = await raw(env, "/api/login", {
    method: "POST",
    headers: { Origin: ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify({ password: PASSWORD }),
  });
  const cookie = login.headers.get("Set-Cookie")!.split(";")[0];
  assert.equal((await raw(env, "/api/prefixes", { headers: { Cookie: cookie } })).status, 200);
  const write = await raw(env, "/api/prefixes/app", {
    method: "PUT",
    headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json", "X-CSRF-Token": login.body.csrf },
    body: JSON.stringify({ prefix: "APP" }),
  });
  assert.equal(write.status, 403);
});
