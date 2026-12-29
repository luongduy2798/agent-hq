import { ChannelType, Client, Events, GatewayIntentBits, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import type { ActionResult, DiscordChannel, DiscordLink, DiscordState } from "../shared/types";

/** Giữ kết nối với Discord. Có tin tag bot thì gọi `ahq discord _event` (lib/discord.py lọc tin và đưa vào planner),
 *  nên cách xử lý tin chỉ nằm ở một chỗ, dù tin đến ngay hay lấy lại sau khi app tắt. */
export interface DiscordDeps {
  token(): string;
  paused(): boolean;
  setPaused(on: boolean): void;
  planners(): string[];
  links(): DiscordLink[];
  saveLinks(links: DiscordLink[]): void;
  ahq(args: string[]): Promise<ActionResult>;
  changed(state: DiscordState): void;
  /** Đổi khi thử với Discord giả. */
  api?: string;
}

const NEEDED = {
  "xem kênh": PermissionFlagsBits.ViewChannel,
  "gửi tin nhắn": PermissionFlagsBits.SendMessages,
  "đọc tin cũ": PermissionFlagsBits.ReadMessageHistory,
  "tạo luồng công khai": PermissionFlagsBits.CreatePublicThreads,
  "gửi tin trong luồng": PermissionFlagsBits.SendMessagesInThreads,
  "thả biểu cảm": PermissionFlagsBits.AddReactions,
};
const INVITE_PERMISSIONS = PermissionsBitField.resolve(Object.values(NEEDED)).toString();
/** Cờ của ứng dụng: được đọc nội dung tin, được xem danh sách thành viên (bản đầy đủ hoặc bản cho bot dưới 100 server) */
const CONTENT = (1 << 18) | (1 << 19);
const MEMBERS = (1 << 14) | (1 << 15);
const CONTENT_LIMITED = 1 << 19;
const MEMBERS_LIMITED = 1 << 15;
const SYNC_EVERY = 3 * 60 * 1000;

type Raw = {
  id: string;
  channel_id: string;
  guild_id?: string;
  webhook_id?: string;
  author?: { id: string };
  mentions?: { id: string }[];
  mention_roles?: string[];
  referenced_message?: { author?: { id: string } } | null;
};

export function createDiscord(deps: DiscordDeps) {
  const api = deps.api || "https://discord.com/api";
  let client: Client | null = null;
  let phase: DiscordState["phase"] = "off";
  let error = "";
  let warning = "";
  let needIntent = false;
  let bot: DiscordState["bot"];
  let owner = "";
  let retry: NodeJS.Timeout | null = null;
  let delay = 0;
  let generation = 0;

  const channels = (): DiscordChannel[] => {
    if (!client?.isReady()) return [];
    const out: DiscordChannel[] = [];
    for (const guild of client.guilds.cache.values()) {
      const me = guild.members.me;
      for (const channel of guild.channels.cache.values()) {
        if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) continue;
        const allowed = me ? channel.permissionsFor(me) : null;
        out.push({
          id: channel.id,
          name: channel.name,
          guildId: guild.id,
          guild: guild.name,
          missing: Object.entries(NEEDED)
            .filter(([, bit]) => !allowed?.has(bit))
            .map(([name]) => name),
        });
      }
    }
    return out.sort((a, b) => a.guild.localeCompare(b.guild) || a.name.localeCompare(b.name));
  };

  const state = (): DiscordState => ({
    phase,
    error: error || undefined,
    warning: warning || undefined,
    needIntent,
    hasToken: !!deps.token(),
    bot,
    owner: owner || undefined,
    inviteUrl: bot && `https://discord.com/oauth2/authorize?client_id=${bot.id}&scope=bot&permissions=${INVITE_PERMISSIONS}`,
    guilds: client?.isReady() ? client.guilds.cache.size : 0,
    channels: channels(),
    links: deps.links(),
    planners: deps.planners(),
  });
  const changed = () => deps.changed(state());

  // ---------- Gọi ahq lần lượt từng việc ----------
  let chain: Promise<unknown> = Promise.resolve();
  let syncQueued = false;
  const call = (args: string[]) => {
    const mine = generation;
    const job = chain.then(async () => {
      if (args[0] === "_sync") syncQueued = false;
      if (mine !== generation) return;
      const result = await deps.ahq(["discord", ...args]);
      const next = result.code === 0 ? "" : (result.output.trim().split("\n").pop() ?? "").replace(/^Discord: /, "");
      if (next !== warning) {
        warning = next;
        changed();
      }
    });
    chain = job.catch(() => {});
    return job;
  };
  const sync = () => {
    if (syncQueued || phase !== "online" || !deps.links().length) return;
    syncQueued = true;
    void call(["_sync"]);
  };
  const timer = setInterval(sync, SYNC_EVERY);

  // ---------- Kết nối ----------
  const rest = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${api}/v10${path}`, {
      method,
      headers: {
        Authorization: `Bot ${deps.token()}`,
        "User-Agent": "DiscordBot (agent-hq, 1.0)",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    return { status: response.status, data: (await response.json().catch(() => ({}))) as any };
  };

  const fail = (text: string, again: boolean) => {
    phase = "error";
    error = text;
    if (again) {
      delay = Math.min(delay ? delay * 2 : 10000, 120000);
      retry = setTimeout(() => void start(), delay);
    }
    changed();
  };

  const close = async () => {
    generation++;
    syncQueued = false;
    if (retry) clearTimeout(retry);
    retry = null;
    const old = client;
    client = null;
    old?.removeAllListeners();
    // Đóng dở lúc đang nối lại có thể báo lỗi: không còn ai nghe thì app sẽ thoát
    old?.on(Events.Error, () => {});
    await old?.destroy().catch(() => {});
  };

  const mentionsMe = (m: Raw, me: string) => {
    if (m.webhook_id || !m.guild_id || m.author?.id === me) return false;
    if (m.mentions?.some((u) => u.id === me) || m.referenced_message?.author?.id === me) return true;
    const roles = client?.guilds.cache.get(m.guild_id)?.roles.cache;
    return !!m.mention_roles?.some((id) => roles?.get(id)?.tags?.botId === me);
  };

  async function start() {
    const closing = close();
    const mine = generation; // bấm liên tục: chỉ lần cuối được chạy tiếp
    await closing;
    if (mine !== generation) return;
    error = warning = "";
    needIntent = false;
    if (!deps.token()) {
      phase = "off";
      bot = undefined;
      return changed();
    }
    if (deps.paused()) {
      phase = "paused";
      return changed();
    }
    phase = "connecting";
    changed();
    let app: { status: number; data: any };
    try {
      app = await rest("GET", "/applications/@me");
    } catch {
      if (mine === generation) fail("Không vào được Discord, đang thử lại. Kiểm tra mạng.", true);
      return;
    }
    if (mine !== generation) return;
    if (app.status === 401) return fail("Mã bot sai hoặc đã bị đổi. Vào trang của bot, Reset Token, rồi dán mã mới.", false);
    if (app.status !== 200) return fail(`Discord báo lỗi ${app.status}, đang thử lại.`, true);
    owner = app.data.team?.name ?? app.data.owner?.global_name ?? app.data.owner?.username ?? "";
    bot = { id: app.data.id, name: app.data.bot?.username ?? app.data.name };
    needIntent = !(app.data.flags & CONTENT) || !(app.data.flags & MEMBERS);
    if (!(app.data.flags & CONTENT))
      return fail("Bot chưa được đọc nội dung tin nhắn (Message Content Intent đang tắt).", false);

    const c = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
      rest: { api },
    });
    client = c;
    const live = () => client === c;
    c.once(Events.ClientReady, () => {
      if (!live()) return;
      bot = { id: c.user!.id, name: c.user!.username };
      phase = "online";
      error = "";
      delay = 0;
      changed();
      sync();
    });
    c.on(Events.ShardReconnecting, () => {
      if (!live()) return;
      phase = "connecting";
      changed();
    });
    const back = () => {
      if (!live() || !c.isReady()) return;
      phase = "online";
      changed();
      sync(); // tin tới trong lúc mất mạng hoặc máy ngủ
    };
    c.on(Events.ShardResume, back);
    c.on(Events.ShardReady, back);
    const lost = () => live() && void close().then(() => fail("Mất kết nối Discord, đang nối lại.", true));
    c.on(Events.ShardDisconnect, lost);
    c.on(Events.Invalidated, lost);
    c.on(Events.Error, () => {});
    for (const event of [
      Events.GuildCreate,
      Events.GuildDelete,
      Events.ChannelCreate,
      Events.ChannelUpdate,
      Events.ChannelDelete,
      Events.GuildRoleUpdate,
      Events.GuildMemberUpdate,
    ] as const)
      c.on(event as any, () => live() && changed());
    // Gói tin gốc: có cả tin trong luồng mà discord.js chưa biết tới
    c.on(Events.Raw as any, (packet: { t?: string; d?: Raw }) => {
      if (!live() || packet.t !== "MESSAGE_CREATE" || !packet.d || !c.user) return;
      if (mentionsMe(packet.d, c.user.id)) void call(["_event", packet.d.channel_id, packet.d.id]);
    });
    try {
      await c.login(deps.token());
      if (!live()) await c.destroy(); // bị thay trong lúc đang đăng nhập
    } catch (e) {
      if (!live()) return;
      const text = e instanceof Error ? e.message : String(e);
      await close();
      if (/token/i.test(text)) return fail("Mã bot sai hoặc đã bị đổi. Dán lại mã mới.", false);
      if (/intent/i.test(text)) {
        needIntent = true;
        return fail("Bot chưa được đọc nội dung tin nhắn (Message Content Intent đang tắt).", false);
      }
      fail("Không nối được Discord, đang thử lại.", true);
    }
  }

  return {
    state,
    start,
    async pause(on: boolean) {
      deps.setPaused(on);
      delay = 0;
      await start();
    },
    /** Bật quyền đọc nội dung tin và xem thành viên cho bot của chính người dùng, thay cho gạt công tắc trên trang Discord. */
    async enableIntents() {
      const app = await rest("GET", "/applications/@me");
      if (app.status !== 200) throw new Error("Không đọc được thông tin bot, kiểm tra lại mã bot");
      const limited = (app.data.flags ?? 0) & (CONTENT_LIMITED | MEMBERS_LIMITED | (1 << 13));
      const result = await rest("PATCH", "/applications/@me", { flags: limited | CONTENT_LIMITED | MEMBERS_LIMITED });
      if (result.status !== 200)
        throw new Error("Discord không cho bật từ app. Bật tay: trang của bot, mục Bot, Message Content Intent và Server Members Intent");
      await start();
    },
    link(planner: string, channelId: string | null) {
      if (!deps.planners().includes(planner)) throw new Error(`Không có planner ${planner}`);
      const rest = deps.links().filter((l) => l.planner !== planner);
      if (channelId) {
        const taken = rest.find((l) => l.channelId === channelId);
        if (taken) throw new Error(`Kênh này đang nối với planner-${taken.planner}. Mỗi kênh chỉ nối một planner`);
        const channel = channels().find((c) => c.id === channelId);
        if (!channel) throw new Error("Không thấy kênh này nữa, thử kết nối lại");
        rest.push({ planner, guildId: channel.guildId, channelId, name: channel.name });
      }
      deps.saveLinks(rest);
      changed();
      sync();
    },
    refresh: changed,
    async stop() {
      clearInterval(timer);
      await close();
    },
  };
}
export type Discord = ReturnType<typeof createDiscord>;
