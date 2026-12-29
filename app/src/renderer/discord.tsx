import { useEffect, useState } from "react";
import type { AgentHQApi, DiscordAction, DiscordState } from "../shared/types";

const PORTAL = "https://discord.com/developers/applications";
const text = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");

/** Mục Discord trong Cài đặt: dán mã bot, mời bot vào server, chọn kênh cho từng planner. */
export function DiscordPanel({ api }: { api: AgentHQApi }) {
  const [state, setState] = useState<DiscordState | null>(null);
  const [token, setToken] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void api.discord().then(setState, () => {});
    return api.onDiscord(setState);
  }, [api]);

  const act = async (action: DiscordAction, done?: () => void) => {
    setBusy(true);
    setError("");
    try {
      setState(await api.discordAction(action));
      done?.();
    } catch (e) {
      setError(text(e));
    } finally {
      setBusy(false);
    }
  };
  if (!state) return null;

  const online = state.phase === "online";
  const pill = {
    off: ["", "Chưa nối"],
    paused: ["warn", "Đang tạm ngắt"],
    connecting: ["warn", "Đang nối…"],
    online: ["ok", "Đã nối"],
    error: ["bad", "Lỗi"],
  }[state.phase];
  const asking = !state.hasToken || editing;
  const serverIds = new Set(state.channels.map((c) => c.guildId));

  return (
    <section className="panel discord">
      <div className="inline">
        <h2>Discord</h2>
        <span className={`pill ${pill[0]}`}>{pill[1]}</span>
        {state.bot && state.phase !== "off" && (
          <span className="muted">
            {state.bot.name}
            {state.owner && `, chủ là ${state.owner}`}
          </span>
        )}
      </div>
      <p className="muted">
        Mỗi người một bot, mỗi planner một kênh. Ai tag bot trong kênh thì planner của kênh đó nhận, trả lời ngay trong luồng dưới
        tin. App phải đang mở thì bot mới online; tắt app thì lần mở sau sẽ nhận nốt.
      </p>

      {asking && (
        <ol className="steps">
          <li>
            Mở{" "}
            <a href={PORTAL} target="_blank" rel="noreferrer">
              trang tạo bot của Discord
            </a>
            , bấm <b>New Application</b>, đặt tên kiểu <b>Planner + tên bạn</b>, ví dụ Planner Nam.
          </li>
          <li>
            Vào mục <b>Bot</b>, bấm <b>Reset Token</b> rồi copy. Mã này như mật khẩu, đừng gửi cho ai.
          </li>
          <li>
            Dán vào đây:
            <div className="inline">
              <input
                type="password"
                value={token}
                placeholder="mã bot"
                spellCheck={false}
                onChange={(e) => setToken(e.target.value)}
              />
              <button
                className="primary"
                disabled={busy || !token.trim()}
                onClick={() =>
                  act({ kind: "token", token }, () => {
                    setToken("");
                    setEditing(false);
                  })
                }
              >
                {busy ? "Đang nối…" : "Kết nối"}
              </button>
              {editing && <button onClick={() => setEditing(false)}>Thôi</button>}
            </div>
          </li>
        </ol>
      )}

      {(error || state.error) && <div className="notice bad">{error || state.error}</div>}
      {online && state.warning && <div className="notice bad">{state.warning}</div>}
      {state.needIntent && state.phase !== "off" && state.phase !== "paused" && (
        <div className="inline intent">
          <span className="muted">
            Bot cần quyền đọc nội dung tin (Message Content) và xem thành viên (Server Members) để hiểu tin và tag đúng người.
          </span>
          <button className="primary" disabled={busy} onClick={() => act({ kind: "intents" })}>
            Bật cho bot
          </button>
        </div>
      )}

      {online && (
        <>
          {state.guilds === 0 && (
            <p>
              Bot chưa ở server nào. Bấm <b>Mời bot vào server</b>, chọn server của team rồi quay lại đây.
            </p>
          )}
          <table className="projects">
            <thead>
              <tr>
                <th>Planner</th>
                <th>Kênh Discord</th>
              </tr>
            </thead>
            <tbody>
              {state.planners.map((planner) => {
                const link = state.links.find((l) => l.planner === planner);
                const channel = state.channels.find((c) => c.id === link?.channelId);
                return (
                  <tr key={planner}>
                    <td>planner-{planner}</td>
                    <td>
                      <select
                        disabled={busy}
                        value={link?.channelId ?? ""}
                        onChange={(e) => act({ kind: "link", planner, channelId: e.target.value || null })}
                      >
                        <option value="">Không nối</option>
                        {link && !channel && <option value={link.channelId}>#{link.name} (bot không còn thấy kênh này)</option>}
                        {state.channels.map((c) => {
                          const taken = state.links.find((l) => l.channelId === c.id && l.planner !== planner);
                          return (
                            <option key={c.id} value={c.id} disabled={!!taken}>
                              #{c.name}
                              {serverIds.size > 1 ? ` · ${c.guild}` : ""}
                              {taken ? ` (của planner-${taken.planner})` : ""}
                            </option>
                          );
                        })}
                      </select>
                      {!!channel?.missing.length && (
                        <div className="warn">Bot thiếu quyền ở kênh này: {channel.missing.join(", ")}. Thêm bot vào kênh.</div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}

      {state.hasToken && (
        <div className="inline">
          {online && state.inviteUrl && (
            <a className="button" href={state.inviteUrl} target="_blank" rel="noreferrer">
              Mời bot vào server
            </a>
          )}
          {state.phase === "error" && (
            <button disabled={busy} onClick={() => act({ kind: "retry" })}>
              Thử lại
            </button>
          )}
          <button
            disabled={busy}
            title="Tạm ngắt: bot offline, planner không nhận tin. Nối lại thì nhận nốt tin đã lỡ"
            onClick={() => act({ kind: "pause", on: state.phase !== "paused" })}
          >
            {state.phase === "paused" ? "Nối lại" : "Tạm ngắt"}
          </button>
          {!editing && (
            <button disabled={busy} onClick={() => setEditing(true)}>
              Đổi mã bot
            </button>
          )}
        </div>
      )}
      {online && (
        <p className="muted">
          Kênh riêng tư: mở cài đặt kênh trên Discord, mục Quyền, thêm bot vào. Mỗi lần có người tag bot là một lượt chạy của
          planner, tính vào hạn mức Claude của bạn.
        </p>
      )}
    </section>
  );
}
