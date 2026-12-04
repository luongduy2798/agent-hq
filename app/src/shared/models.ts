/** Model trên máy (từ `ahq models`): danh sách Codex, model mặc định của Codex, alias Claude -> model thật. */
export interface CodexModel {
  slug: string;
  name: string;
  /** Mô tả của Codex, vd "Fast, go-to model for coding and everyday work." */
  desc?: string;
  efforts: string[];
}
export interface MachineModels {
  codex: CodexModel[];
  /** Model Codex dùng khi task chọn "codex" (model trong ~/.codex/config.toml). */
  codex_default: string;
  /** Alias Claude -> model thật lần chạy gần nhất (sonnet -> claude-sonnet-5-5). */
  claude: Record<string, string>;
}
export const NO_MODELS: MachineModels = { codex: [], codex_default: "", claude: {} };

export const CLAUDE_MODELS = ["haiku", "sonnet", "opus"] as const;
export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

export const isCodex = (model: string) => model === "codex" || model.startsWith("codex/");
const codexSlug = (model: string, m: MachineModels) =>
  model === "codex" ? m.codex_default : model.startsWith("codex/") ? model.slice(6) : "";

/** Tên dễ đọc: claude-sonnet-5-5 -> Sonnet 5.5; slug Codex -> tên trong danh sách Codex. */
export function prettyModel(id: string, m: MachineModels) {
  const codex = m.codex.find((c) => c.slug === id);
  if (codex) return codex.name;
  const claude = /^claude-([a-z]+)-(\d+(?:-\d{1,2})*)(?:-\d{8})?$/.exec(id);
  if (claude) return `${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2].replace(/-/g, ".")}`;
  return id;
}

/** Model thật: lần chạy gần nhất, hoặc model mà alias/codex đang trỏ tới trên máy. */
export function actualModel(model: string, m: MachineModels, runModel = "") {
  if (runModel) return runModel;
  if (isCodex(model)) return codexSlug(model, m);
  return m.claude[model] ?? "";
}

/** Nhãn ngắn: "Sonnet 5.5", "codex · GPT-6.2-Sol"; chưa biết model thật thì dùng tên alias. */
export function modelLabel(model: string, m: MachineModels, runModel = "") {
  if (!model) return "mặc định";
  const actual = actualModel(model, m, runModel);
  if (isCodex(model)) return `codex · ${actual ? prettyModel(actual, m) : "mặc định trên máy"}`;
  return actual ? prettyModel(actual, m) : model;
}

type Option = { value: string; label: string; title?: string };

/** Lựa chọn model: Claude (kèm model thật), rồi nếu có Codex thì "codex" (mặc định trên máy) và từng model Codex. */
export function modelOptions(m: MachineModels, withCodex: boolean): Option[] {
  const options: Option[] = CLAUDE_MODELS.map((v) => ({
    value: v,
    label: m.claude[v] ? `${v} · ${prettyModel(m.claude[v], m)}` : v,
  }));
  if (!withCodex) return options;
  const def = m.codex_default ? prettyModel(m.codex_default, m) : "";
  options.push({ value: "codex", label: `codex · mặc định trên máy${def ? ` (${def})` : ""}` });
  for (const c of m.codex) options.push({ value: `codex/${c.slug}`, label: `codex · ${c.name}`, title: c.desc });
  return options;
}

/** Mức suy luận model hỗ trợ: Claude low..max; Codex theo danh sách của model (có model tới ultra). */
export function effortOptions(model: string, m: MachineModels): Option[] {
  let list: readonly string[] = CLAUDE_EFFORTS;
  if (isCodex(model)) {
    const codex = m.codex.find((c) => c.slug === codexSlug(model, m));
    list = codex?.efforts.length ? codex.efforts : ["low", "medium", "high", "xhigh"];
  }
  return list.map((e) => ({ value: e, label: e === "xhigh" ? "xhigh (rất cao)" : e }));
}
