import {
  AppError,
  type Env,
  type RequestContext,
  classify,
  exec,
} from "./types";
import {
  appLogin,
  appLoginCode,
  bearerMatches,
  csrfCheck,
  jsonBody,
  login,
  originCheck,
  session,
  sessionCookie,
  textField,
} from "./security";
import { dispatcherState, recordDispatcherRun } from "./dispatcher";
import { listGroups, setGroups } from "./groups";
import { listPrefixes, parseId, setPrefix } from "./keys";
import { machineModels, setMachineModels } from "./models";
import {
  addProjects,
  deleteProject,
  createTask,
  deleteTask,
  getTask,
  listProjects,
  listTasks,
  recordRun,
  STATUSES,
  taskEvents,
  updateTask,
} from "./tasks";

const json = (
  value: unknown,
  status = 200,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

/** Actor recorded in task events: from X-AHQ-Actor for agents, "web" for the browser. */
function agentActor(request: Request) {
  const value = (request.headers.get("X-AHQ-Actor") || "cli").toLowerCase();
  return /^[a-z0-9-]{1,30}$/.test(value) ? value : "cli";
}

async function route(
  request: Request,
  env: Env,
  context: RequestContext,
): Promise<Response> {
  const url = new URL(request.url),
    path = url.pathname,
    method = request.method;
  if (path === "/healthz") {
    env.database.raw.prepare("SELECT 1").get();
    return json({ ok: true });
  }
  const appLink = path.match(/^\/app-login\/([\w-]{43})$/);
  if (appLink && env.APP_LOGIN === "1" && method === "GET") {
    const result = await appLogin(env, appLink[1]);
    return new Response(null, {
      status: 302,
      headers: {
        Location: "/",
        "Set-Cookie": sessionCookie(result.token, env),
        "Cache-Control": "no-store",
      },
    });
  }
  if (!path.startsWith("/api/")) return env.assets.fetch(request);
  if (!env.SESSION_SECRET || !env.ADMIN_PASSWORD_HASH || !env.API_TOKEN)
    throw new AppError("server_not_configured", 503);
  const mutation = !["GET", "HEAD"].includes(method);

  let actor: string;
  if (request.headers.has("Authorization")) {
    if (!bearerMatches(request, env))
      throw new AppError("unauthenticated", 401);
    actor = agentActor(request);
    if (
      path === "/api/app-login" &&
      method === "POST" &&
      env.APP_LOGIN === "1"
    )
      return json({ path: `/app-login/${appLoginCode()}` });
  } else {
    if (mutation) originCheck(request, env);
    if (path === "/api/login" && method === "POST") {
      const body = await jsonBody(request);
      const result = await login(
        request,
        env,
        textField(body.password, "password", 500),
        context.remoteAddress,
      );
      return json({ csrf: result.csrf }, 200, {
        "Set-Cookie": sessionCookie(result.token, env),
      });
    }
    const current = await session(request, env);
    if (mutation) csrfCheck(request, current);
    if (path === "/api/session" && method === "GET")
      return json({ csrf: current.csrf, statuses: STATUSES });
    if (path === "/api/logout" && method === "POST") {
      exec(env, "DELETE FROM sessions WHERE id=?", current.id);
      return json({ ok: true }, 200, {
        "Set-Cookie": sessionCookie("", env, true),
      });
    }
    actor = "web";
  }

  if (path === "/api/dispatcher" && method === "GET")
    return json(dispatcherState(env));
  if (path === "/api/dispatcher/runs" && method === "POST") {
    // Chỉ dispatcher (token) được ghi; web chỉ đọc
    if (actor === "web") throw new AppError("forbidden", 403);
    return json(recordDispatcherRun(env, await jsonBody(request)), 201);
  }
  if (path === "/api/models" && method === "GET") return json(machineModels(env));
  if (path === "/api/models" && method === "PUT") {
    // Chỉ máy Mac (token) gửi danh sách; web chỉ đọc
    if (actor === "web") throw new AppError("forbidden", 403);
    return json(setMachineModels(env, await jsonBody(request)));
  }
  if (path === "/api/groups" && method === "GET") return json(listGroups(env));
  if (path === "/api/groups" && method === "PUT") {
    // Chỉ máy Mac (token, ahq sync-projects) gửi nhóm; web chỉ đọc để lọc
    if (actor === "web") throw new AppError("forbidden", 403);
    return json(setGroups(env, await jsonBody(request)));
  }
  if (path === "/api/prefixes" && method === "GET") return json(listPrefixes(env, url.searchParams.get("for")));
  const planner = path.match(/^\/api\/prefixes\/([^/]+)$/);
  if (planner && method === "PUT") {
    // Đổi trong app hoặc bằng ahq prefix (token); web chỉ đọc
    if (actor === "web") throw new AppError("forbidden", 403);
    return json(setPrefix(env, decodeURIComponent(planner[1]), (await jsonBody(request)).prefix));
  }
  if (path === "/api/projects" && method === "GET")
    return json(listProjects(env));
  if (path === "/api/projects" && method === "PUT")
    return json(addProjects(env, (await jsonBody(request)).names));
  const project = path.match(/^\/api\/projects\/([^/]+)$/);
  if (project && method === "DELETE") {
    // Chỉ app/ahq (token) được xóa dự án; web không
    if (actor === "web") throw new AppError("forbidden", 403);
    return json(deleteProject(env, decodeURIComponent(project[1]), url.searchParams.get("tasks")));
  }
  if (path === "/api/tasks" && method === "GET")
    return json(
      listTasks(env, {
        status: url.searchParams.get("status"),
        project: url.searchParams.get("project"),
        open: url.searchParams.get("open") === "1",
      }),
    );
  if (path === "/api/tasks" && method === "POST")
    return json(createTask(env, await jsonBody(request), actor), 201);
  const task = path.match(/^\/api\/tasks\/([^/]+)(?:\/(run|events))?$/);
  if (task) {
    const id = parseId(env, decodeURIComponent(task[1]));
    if (!task[2] && method === "GET") return json(getTask(env, id));
    if (!task[2] && method === "PATCH")
      return json(updateTask(env, id, await jsonBody(request), actor));
    if (!task[2] && method === "DELETE") {
      deleteTask(env, id);
      return json({ ok: true });
    }
    if (task[2] === "run" && method === "POST")
      return json(recordRun(env, id, await jsonBody(request), actor));
    if (task[2] === "events" && method === "GET")
      return json(taskEvents(env, id));
  }
  throw new AppError("not_found", 404);
}

export async function handleRequest(
  request: Request,
  env: Env,
  context: RequestContext,
) {
  let response: Response;
  try {
    response = await route(request, env, context);
  } catch (error) {
    if (!(error instanceof AppError))
      console.error(error instanceof Error ? error.message : error);
    response = json(
      { error: classify(error) },
      error instanceof AppError ? error.status : 500,
    );
  }
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
  if (new URL(request.url).pathname.startsWith("/api/"))
    headers.set("Cache-Control", "no-store");
  if (env.APP_ORIGIN?.startsWith("https:"))
    headers.set("Strict-Transport-Security", "max-age=31536000");
  return new Response(response.body, { status: response.status, headers });
}
