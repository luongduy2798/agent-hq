import assert from "node:assert/strict";
import test from "node:test";
import { blocksToText, notionId } from "../server/notion";
import { agent, makeEnv } from "./helpers";

const DB = "0123456789abcdef0123456789abcdef";
const text = (content: string) => [{ plain_text: content }];

function fakeNotion(pages: any[], calls: string[] = []) {
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push(
      `${init?.method || "GET"} ${url.replace("https://api.notion.com/v1", "")}`,
    );
    assert.equal(
      new Headers(init?.headers).get("Notion-Version"),
      "2022-06-28",
    );
    if (url.includes("/users"))
      return Response.json({
        results: [
          { id: "u-other", person: { email: "other@x.test" } },
          { id: "u-me", person: { email: "me@x.test" } },
        ],
        has_more: false,
      });
    if (url.includes(`/databases/${DB}/query`))
      return Response.json({ results: pages, has_more: false });
    const block = url.match(/\/blocks\/([^/]+)\/children/);
    if (block)
      return Response.json({
        results: [
          { type: "heading_2", heading_2: { rich_text: text("Goal") } },
          {
            type: "paragraph",
            paragraph: { rich_text: text(`Body of ${block[1]}`) },
          },
          { type: "to_do", to_do: { rich_text: text("check"), checked: true } },
        ],
        has_more: false,
      });
    return new Response("{}", { status: 404 });
  };
  return fetcher;
}
const page = (id: string, title: string) => ({
  object: "page",
  id,
  url: `https://www.notion.so/${id}`,
  properties: {
    Task: { type: "title", title: text(title) },
    Notes: { type: "rich_text", rich_text: text(`notes ${id}`) },
  },
});

test("notionId accepts URLs and dashed ids", () => {
  assert.equal(
    notionId(
      `https://www.notion.so/team/Tasks-${DB}?v=fedcba9876543210fedcba9876543210`,
    ),
    "fedcba9876543210fedcba9876543210",
  );
  assert.equal(notionId(`https://www.notion.so/team/Tasks-${DB}`), DB);
  assert.equal(notionId("01234567-89ab-cdef-0123-456789abcdef"), DB);
  assert.throws(() => notionId("nope"));
});

test("blocks render as markdown", () => {
  assert.equal(
    blocksToText([
      {
        type: "numbered_list_item",
        numbered_list_item: { rich_text: text("a") },
      },
      {
        type: "numbered_list_item",
        numbered_list_item: { rich_text: text("b") },
      },
      { type: "code", code: { rich_text: text("x=1"), language: "js" } },
    ]),
    "1. a\n2. b\n```js\nx=1\n```",
  );
});

test("import needs NOTION_TOKEN", async () => {
  const env = await makeEnv();
  const result = await agent(env, "POST", "/api/import/notion", {
    database: DB,
  });
  assert.equal(result.status, 503);
});

test("import creates Backlog tasks, filters by person, and dedupes", async () => {
  const env = await makeEnv({ NOTION_TOKEN: "secret" });
  const calls: string[] = [];
  const options = {
    fetcher: fakeNotion([page("p1", "Login page"), page("p2", "API")], calls),
    delayMs: 0,
  };
  const body = {
    database: DB,
    project: "app",
    people_prop: "Assignee",
    person_email: "ME@x.test",
    spec_prop: "Notes",
  };
  const first = await agent(env, "POST", "/api/import/notion", body, options);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, {
    created: 2,
    updated: 0,
    skipped: 0,
    total: 2,
  });
  assert.ok(calls.some((c) => c.startsWith("POST /databases/")));
  const tasks = (await agent(env, "GET", "/api/tasks")).body;
  assert.equal(tasks[0].status, "Backlog");
  assert.equal(tasks[0].project, "app");
  assert.equal(tasks[0].source_url, "https://www.notion.so/p1");
  assert.match(tasks[0].spec, /notes p1/);
  assert.match(tasks[0].spec, /## Goal/);
  assert.match(tasks[0].spec, /- \[x\] check/);

  // Re-import: unchanged → skipped; renamed Backlog task → updated; non-Backlog → skipped.
  await agent(env, "PATCH", "/api/tasks/2", { status: "Ready" });
  const again = await agent(env, "POST", "/api/import/notion", body, {
    fetcher: fakeNotion([page("p1", "Login page v2"), page("p2", "API v2")]),
    delayMs: 0,
  });
  assert.deepEqual(again.body, {
    created: 0,
    updated: 1,
    skipped: 1,
    total: 2,
  });
  assert.equal(
    (await agent(env, "GET", "/api/tasks/1")).body.name,
    "Login page v2",
  );
  assert.equal((await agent(env, "GET", "/api/tasks/2")).body.name, "API");
});

test("unknown person is reported", async () => {
  const env = await makeEnv({ NOTION_TOKEN: "secret" });
  const result = await agent(
    env,
    "POST",
    "/api/import/notion",
    { database: DB, people_prop: "Assignee", person_email: "nobody@x.test" },
    { fetcher: fakeNotion([]), delayMs: 0 },
  );
  assert.equal(result.status, 404);
  assert.equal(result.body.error, "notion_user_not_found");
});
