import { useEffect, useState } from "react";
import type { AgentHQApi, AppState, Group, Project } from "../shared/types";
import { groupErrors } from "../shared/types";

export const errorText = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");

interface Props {
  api: AgentHQApi;
  state: AppState;
  setState: (s: AppState) => void;
}
type Notice = { ok: boolean; text: string } | null;
const NoticeLine = ({ notice }: { notice: Notice }) =>
  notice && <div className={notice.ok ? "notice ok" : "notice bad"}>{notice.text}</div>;

/** Tiền tố mã task của từng planner, kèm gợi ý cho planner sắp thêm. null: board bản cũ chưa có, khi đó không hiện ô này. */
function usePrefixes(api: AgentHQApi, extra: string) {
  const [prefixes, setPrefixes] = useState<Record<string, string> | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let on = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    void api.prefixes(extra).then((p) => {
      if (!on) return;
      setPrefixes(p);
      if (!p) retry = setTimeout(() => setTurn((n) => n + 1), 20000); // board chưa mở kịp hoặc sắp được cập nhật
    });
    return () => {
      on = false;
      clearTimeout(retry);
    };
  }, [api, extra, turn]);
  return { prefixes, reload: () => setTurn((n) => n + 1) };
}

const prefixProblem = (prefixes: Record<string, string>, planner: string, value: string) => {
  if (!/^[A-Z][A-Z0-9]{1,3}$/.test(value)) return "Gồm 2 đến 4 chữ hoặc số, bắt đầu bằng chữ";
  const other = Object.keys(prefixes).find((p) => p !== planner && prefixes[p] === value);
  return other && `${value} đang dùng cho ${other}`;
};

function PrefixInput({ value, problem, onChange }: { value: string; problem?: string; onChange: (v: string) => void }) {
  return (
    <label>
      <span>Mã task</span>
      <input value={value} maxLength={4} onChange={(e) => onChange(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))} />
      <small className={problem ? "field-bad" : "muted"}>{problem ?? `Task mới sẽ là ${value}-1, ${value}-2… Task cũ giữ mã cũ.`}</small>
    </label>
  );
}

/** Dự án và planner chung. Màn cài lần đầu và Cài đặt đều dùng chính phần này: sửa ở đây là đổi cả hai chỗ. */
export function ProjectsPanel({ api, state, setState }: Props) {
  // old: tên đang lưu của dự án đang sửa; không có thì là dự án sắp thêm
  const [form, setForm] = useState<(Project & { old?: string; problem?: string; prefix?: string }) | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [deleteTasks, setDeleteTasks] = useState(false);
  const [output, setOutput] = useState("");
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const groupOf = (name?: string) => state.groups.find((g) => name && g.projects.includes(name))?.name;
  const planner = form?.name.trim() ?? "";
  const { prefixes, reload } = usePrefixes(api, planner);
  // Dự án chung planner thì mã task đặt ở planner chung bên dưới
  const prefix = groupOf(form?.old) ? undefined : (form?.prefix ?? prefixes?.[planner]);
  const badPrefix = prefixes && prefix !== undefined ? prefixProblem(prefixes, planner, prefix) : undefined;
  const act = async (work: () => Promise<string>) => {
    setBusy(true);
    setNotice(null);
    setOutput("");
    try {
      setNotice({ ok: true, text: await work() });
    } catch (e) {
      setNotice({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  const pick = async () => {
    const path = await api.pickRepo();
    if (!path) return;
    setNotice(null);
    setRemoving(null);
    const info = await api.repoInfo(path);
    setForm((f) =>
      f?.old ? { ...f, path: info.path, problem: info.problem } : { name: info.name, path: info.path, branch: info.branch, test: "", problem: info.problem },
    );
  };
  const save = () =>
    act(async () => {
      if (!form) return "";
      const { old, problem: _, prefix: typed, ...project } = form;
      setState(await api.saveProjects(old ? state.projects.map((p) => (p.name === old ? project : p)) : [...state.projects, project]));
      setForm(null);
      try {
        if (typed && typed !== prefixes?.[planner]) await api.setPrefix(planner, typed);
      } finally {
        reload();
      }
      return `Đã ${old ? "lưu" : "thêm"} ${project.name}`;
    });
  const remove = () =>
    act(async () => {
      const name = removing!;
      const result = await api.removeProject(name, deleteTasks);
      setState(result.state);
      setOutput(result.output);
      setRemoving(null);
      return `Đã xóa dự án ${name}`;
    });

  const fields = form && !form.problem && (
    <div className="form">
      <label>
        <span>Tên dự án</span>
        <input
          value={form.name}
          disabled={!!groupOf(form.old)}
          title={groupOf(form.old) && `Đang chung planner ${groupOf(form.old)}: tách ra trước khi đổi tên`}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
      </label>
      <label>
        <span>Nhánh chính</span>
        <input value={form.branch} onChange={(e) => setForm({ ...form, branch: e.target.value })} />
      </label>
      <label>
        <span>Lệnh kiểm tra code (bỏ trống được)</span>
        <input value={form.test} placeholder="npm test" onChange={(e) => setForm({ ...form, test: e.target.value })} />
      </label>
      {prefix !== undefined && <PrefixInput value={prefix} problem={badPrefix} onChange={(v) => setForm({ ...form, prefix: v })} />}
    </div>
  );
  const editor = (
    <>
      {form?.problem && (
        <div className="notice bad">
          {form.path}: {form.problem}
        </div>
      )}
      {fields}
      <div className="inline">
        <button disabled={busy} onClick={pick}>
          {form ? "Chọn thư mục khác" : "Chọn thư mục dự án…"}
        </button>
        {fields && (
          <button className="primary" disabled={busy || !form.name.trim() || !form.branch.trim() || !!badPrefix} onClick={save}>
            {busy ? "Đang lưu…" : form.old ? "Lưu" : `Thêm ${form.name || "dự án"}`}
          </button>
        )}
        {form && (
          <button disabled={busy} onClick={() => setForm(null)}>
            Thôi
          </button>
        )}
      </div>
    </>
  );

  return (
    <>
      <p className="muted">
        Mỗi dự án là một repo git đã có trên GitHub, đã tải về máy. Mỗi dự án có một planner; nhiều repo làm chung (app, server, admin) thì thêm
        đủ rồi gộp về một planner.
      </p>
      {state.projects.map((p) => (
        <div key={p.name}>
          <div className="check-row">
            <span className="tick ok">✓</span>
            <b>{p.name}</b>
            <span className="muted">
              {p.path} · {p.branch}
              {!groupOf(p.name) && prefixes?.[p.name] && ` · mã task ${prefixes[p.name]}`}
            </span>
            <button
              disabled={busy}
              onClick={() => {
                setForm({ ...p, old: p.name });
                setRemoving(null);
                setNotice(null);
              }}
            >
              Sửa
            </button>
            <button
              className="danger"
              disabled={busy}
              onClick={() => {
                setForm(null);
                setOutput("");
                setDeleteTasks(false);
                const group = groupOf(p.name);
                setRemoving(group ? null : p.name);
                setNotice(group ? { ok: false, text: `${p.name} đang chung planner ${group}: bỏ ra khỏi planner chung trước rồi mới xóa` } : null);
              }}
            >
              Xóa
            </button>
          </div>
          {form?.old === p.name && <div className="row-editor">{editor}</div>}
          {removing === p.name && (
            <div className="remove-project">
              <b>Xóa dự án {removing}?</b>
              <p className="muted">
                Đóng planner, xóa worktree và file state của dự án, cất <code>plans/{removing}.md</code> vào <code>plans/archive/</code>, bỏ khỏi
                projects.conf và xóa trên board. Thư mục repo và nhánh trên GitHub giữ nguyên. Không xóa được khi còn worker đang chạy task của
                dự án.
              </p>
              <label className="radio">
                <input type="radio" checked={!deleteTasks} onChange={() => setDeleteTasks(false)} />
                Giữ task trên board để tra cứu (task còn mở chuyển sang Cancelled)
              </label>
              <label className="radio">
                <input type="radio" checked={deleteTasks} onChange={() => setDeleteTasks(true)} />
                Xóa hẳn mọi task của dự án trên board (kèm log)
              </label>
              <div className="inline">
                <button className="danger" disabled={busy} onClick={remove}>
                  {busy ? "Đang xóa…" : `Xóa ${removing}`}
                </button>
                <button disabled={busy} onClick={() => setRemoving(null)}>
                  Thôi
                </button>
              </div>
            </div>
          )}
        </div>
      ))}
      {!form?.old && editor}
      <NoticeLine notice={notice} />
      {output && <pre className="output">{output}</pre>}
      <SharedPlanner api={api} state={state} setState={setState} />
    </>
  );
}

/** Tên gợi ý cho planner chung: phần đầu chung của tên các dự án (shop-web, shop-api thành shop). */
function commonName(picked: string[]) {
  let name = picked[0] ?? "";
  for (const p of picked) while (!p.startsWith(name)) name = name.slice(0, -1);
  return name.replace(/[._-]+$/, "");
}

/** Gộp các repo làm chung về một planner (groups.conf). Hiện khi đã có từ hai dự án. */
function SharedPlanner({ api, state, setState }: Props) {
  // old: planner chung đang sửa; không có thì là đang chọn để gộp mới
  const [old, setOld] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [typed, setTyped] = useState<string | null>(null);
  const [typedPrefix, setTypedPrefix] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const names = state.projects.map((p) => p.name);
  const others = state.groups.filter((g) => g.name !== old);
  // Gồm cả tên không còn trong projects.conf (sửa tay groups.conf) để bỏ chọn được
  const mine = state.groups.find((g) => g.name === old)?.projects ?? [];
  const free = [...names, ...mine.filter((n) => !names.includes(n))].filter((n) => !others.some((g) => g.projects.includes(n)));
  const next: Group = { name: (typed ?? commonName(picked)).trim(), projects: picked };
  const { prefixes, reload } = usePrefixes(api, next.name);
  if (names.length < 2 && !state.groups.length) return null;
  const prefix = typedPrefix ?? prefixes?.[next.name];
  const badPrefix = prefixes && prefix !== undefined ? prefixProblem(prefixes, next.name, prefix) : undefined;
  const problem = picked.length > 1 && next.name ? groupErrors([...others, next], names)[0] : undefined;
  const reset = () => {
    setOld(null);
    setPicked([]);
    setTyped(null);
    setTypedPrefix(null);
  };
  const save = async (groups: Group[], done: string, newPrefix?: string | null) => {
    setBusy(true);
    setNotice(null);
    try {
      setState(await api.saveGroups(groups));
      reset();
      if (newPrefix && newPrefix !== prefixes?.[next.name]) await api.setPrefix(next.name, newPrefix);
      setNotice({ ok: true, text: done });
    } catch (e) {
      setNotice({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
      reload();
    }
  };
  return (
    <div className="shared-planner">
      <b>Planner chung</b>
      {others.map((g) => (
        <div className="check-row" key={g.name}>
          <span className="tick ok">✓</span>
          <b>{g.name}</b>
          <span className="muted">
            {g.projects.join(", ")}
            {prefixes?.[g.name] && ` · mã task ${prefixes[g.name]}`}
          </span>
          <button
            disabled={busy}
            onClick={() => {
              setOld(g.name);
              setPicked(g.projects);
              setTyped(g.name);
              setTypedPrefix(null);
              setNotice(null);
            }}
          >
            Sửa
          </button>
          <button
            className="danger"
            disabled={busy}
            onClick={() => save(state.groups.filter((x) => x.name !== g.name), `Đã tách ${g.name}: mỗi dự án có planner riêng`)}
          >
            Tách ra
          </button>
        </div>
      ))}
      {(old !== null || free.length > 1) && (
        <>
          <p className="muted">
            {old !== null
              ? `Dự án dùng chung planner ${old}:`
              : "Chọn các dự án dùng chung một planner. Mỗi dự án vẫn có task và PR riêng. Không chọn thì mỗi dự án một planner."}
          </p>
          <div className="group-members">
            {free.map((name) => (
              <label key={name} className="check">
                <input
                  type="checkbox"
                  checked={picked.includes(name)}
                  onChange={(e) => setPicked(free.filter((n) => (n === name ? e.target.checked : picked.includes(n))))}
                />
                {name}
              </label>
            ))}
          </div>
        </>
      )}
      {(old !== null || picked.length > 1) && (
        <div className="form">
          <label>
            <span>Tên planner chung</span>
            <input value={typed ?? next.name} placeholder="vd: shop" onChange={(e) => setTyped(e.target.value)} />
          </label>
          {prefix !== undefined && next.name && <PrefixInput value={prefix} problem={badPrefix} onChange={setTypedPrefix} />}
        </div>
      )}
      {(old !== null || picked.length > 1) && (
        <div className="inline">
          <button
            className="primary"
            disabled={busy || picked.length < 2 || !next.name || !!problem || !!badPrefix}
            onClick={() => save([...others, next], `Đã gộp ${next.projects.join(", ")} về planner ${next.name}`, typedPrefix)}
          >
            {busy ? "Đang lưu…" : old !== null ? "Lưu" : `Gộp ${picked.length} dự án`}
          </button>
          <button disabled={busy} onClick={reset}>
            Thôi
          </button>
        </div>
      )}
      {problem && <div className="notice bad">{problem}</div>}
      <NoticeLine notice={notice} />
    </div>
  );
}
