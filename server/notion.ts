import { AppError, type Env, get, transaction, exec, now } from "./types";
import { createTask, type TaskRow } from "./tasks";

const NOTION = "https://api.notion.com/v1";
const VERSION = "2022-06-28";
const MAX_PAGES = 200;
const MAX_BLOCKS = 300;
const MAX_SPEC = 100000;

export interface ImportOptions {
  fetcher?: typeof fetch;
  /** Pause between Notion requests; Notion allows about 3 requests a second. */
  delayMs?: number;
}

export function notionId(value: unknown) {
  const match = String(value ?? "")
    .replaceAll("-", "")
    .match(/[0-9a-f]{32}(?![0-9a-f])/gi);
  if (!match) throw new AppError("invalid_notion_database");
  return match[match.length - 1].toLowerCase();
}

const plain = (items: any[] | undefined) =>
  (items || []).map((item) => item?.plain_text ?? "").join("");

/** Renders any Notion property as plain text. */
export function propertyText(property: any): string {
  if (!property) return "";
  switch (property.type) {
    case "title":
      return plain(property.title);
    case "rich_text":
      return plain(property.rich_text);
    case "select":
      return property.select?.name ?? "";
    case "status":
      return property.status?.name ?? "";
    case "multi_select":
      return (property.multi_select || []).map((x: any) => x.name).join(", ");
    case "number":
      return property.number == null ? "" : String(property.number);
    case "url":
    case "email":
    case "phone_number":
      return property[property.type] ?? "";
    case "checkbox":
      return property.checkbox ? "yes" : "no";
    case "date":
      return [property.date?.start, property.date?.end]
        .filter(Boolean)
        .join(" → ");
    case "people":
      return (property.people || [])
        .map((p: any) => p.name || p.person?.email || p.id)
        .join(", ");
    default:
      return "";
  }
}

/** Converts top-level page blocks into markdown-ish text. */
export function blocksToText(blocks: any[]) {
  let number = 0;
  return blocks
    .map((block) => {
      const data = block?.[block?.type] || {};
      const content = plain(data.rich_text);
      if (block.type !== "numbered_list_item") number = 0;
      switch (block.type) {
        case "heading_1":
          return `# ${content}`;
        case "heading_2":
          return `## ${content}`;
        case "heading_3":
          return `### ${content}`;
        case "bulleted_list_item":
          return `- ${content}`;
        case "numbered_list_item":
          return `${++number}. ${content}`;
        case "to_do":
          return `- [${data.checked ? "x" : " "}] ${content}`;
        case "quote":
        case "callout":
          return `> ${content}`;
        case "code":
          return `\`\`\`${data.language || ""}\n${content}\n\`\`\``;
        case "divider":
          return "---";
        case "paragraph":
        case "toggle":
          return content;
        default:
          return "";
      }
    })
    .filter((line, index, lines) => line || (index > 0 && lines[index - 1]))
    .join("\n")
    .trim();
}

export async function importNotion(
  env: Env,
  body: Record<string, any>,
  actor: string,
  options: ImportOptions = {},
) {
  if (!env.NOTION_TOKEN) throw new AppError("notion_not_configured", 503);
  const fetcher = options.fetcher || fetch;
  const delay = options.delayMs ?? 350;
  const database = notionId(body.database);
  const project =
    body.project === undefined || body.project === ""
      ? ""
      : String(body.project).slice(0, 100);
  const specProp =
    typeof body.spec_prop === "string" ? body.spec_prop.slice(0, 100) : "";

  let first = true;
  async function call(path: string, method = "GET", payload?: unknown) {
    for (let attempt = 0; ; attempt++) {
      if (!first && delay) await new Promise((r) => setTimeout(r, delay));
      first = false;
      const response = await fetcher(`${NOTION}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${env.NOTION_TOKEN}`,
          "Notion-Version": VERSION,
          ...(payload ? { "Content-Type": "application/json" } : {}),
        },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
        signal: AbortSignal.timeout(15000),
      });
      if (response.status === 429 && attempt < 3) {
        const wait = Number(response.headers.get("Retry-After") || 1);
        await new Promise((r) => setTimeout(r, Math.min(wait, 10) * 1000));
        continue;
      }
      if (!response.ok)
        throw new AppError(
          `notion_http_${response.status}`,
          response.status === 404 ? 404 : 502,
        );
      return (await response.json()) as any;
    }
  }

  const filters: any[] = [];
  if (body.filter !== undefined) {
    if (!body.filter || typeof body.filter !== "object")
      throw new AppError("invalid_filter");
    filters.push(body.filter);
  }
  if (body.people_prop || body.person_email) {
    if (
      typeof body.people_prop !== "string" ||
      typeof body.person_email !== "string"
    )
      throw new AppError("invalid_people_filter");
    const email = body.person_email.trim().toLowerCase();
    let user: string | undefined;
    let cursor: string | undefined;
    do {
      const page = await call(
        `/users?page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      user = (page.results || []).find(
        (u: any) => u.person?.email?.toLowerCase() === email,
      )?.id;
      cursor = page.has_more ? page.next_cursor : undefined;
    } while (!user && cursor);
    if (!user) throw new AppError("notion_user_not_found", 404);
    filters.push({ property: body.people_prop, people: { contains: user } });
  }

  const pages: any[] = [];
  let cursor: string | undefined;
  do {
    const result = await call(`/databases/${database}/query`, "POST", {
      page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {}),
      ...(filters.length
        ? { filter: filters.length === 1 ? filters[0] : { and: filters } }
        : {}),
    });
    pages.push(...(result.results || []));
    cursor = result.has_more ? result.next_cursor : undefined;
  } while (cursor && pages.length < MAX_PAGES);

  const summary = { created: 0, updated: 0, skipped: 0, total: 0 };
  for (const page of pages.slice(0, MAX_PAGES)) {
    if (page.object !== "page" || page.archived || page.in_trash) continue;
    summary.total++;
    const props = page.properties || {};
    const title = Object.values(props).find((p: any) => p?.type === "title");
    const name = (propertyText(title) || "(không tên)").slice(0, 300);
    const blocks: any[] = [];
    let blockCursor: string | undefined;
    do {
      const result = await call(
        `/blocks/${page.id}/children?page_size=100${blockCursor ? `&start_cursor=${encodeURIComponent(blockCursor)}` : ""}`,
      );
      blocks.push(...(result.results || []));
      blockCursor = result.has_more ? result.next_cursor : undefined;
    } while (blockCursor && blocks.length < MAX_BLOCKS);
    const spec = [
      specProp ? propertyText(props[specProp]) : "",
      blocksToText(blocks),
      `Nguồn: ${page.url}`,
    ]
      .filter(Boolean)
      .join("\n\n")
      .slice(0, MAX_SPEC);
    const url = String(page.url || `notion:${page.id}`);
    const existing = get<TaskRow>(
      env,
      "SELECT * FROM tasks WHERE source_url=?",
      url,
    );
    if (!existing) {
      createTask(env, { name, spec, project, status: "Backlog" }, actor, url);
      summary.created++;
    } else if (
      existing.status === "Backlog" &&
      (existing.name !== name || existing.spec !== spec)
    ) {
      transaction(env, () => {
        exec(
          env,
          "UPDATE tasks SET name=?, spec=?, updated_at=? WHERE id=?",
          name,
          spec,
          now(),
          existing.id,
        );
        exec(
          env,
          "INSERT INTO task_events (task_id,at,actor,kind,detail) VALUES (?,?,?,?,?)",
          existing.id,
          now(),
          actor,
          "edit",
          "notion re-import",
        );
      });
      summary.updated++;
    } else summary.skipped++;
  }
  return summary;
}
