import { AppError, type Env, all, exec, get, now, transaction } from "./types";

export const TRIGGERS = ["schedule", "kick", "app", "manual"] as const;
const KEEP = 500;

interface Run {
  at: string;
  trigger: string;
  interval_sec: number;
  paused: number;
  alerts: string;
}

/** Records one dispatcher start (sent by dispatcher.sh). Keeps the last KEEP rows. */
export function recordDispatcherRun(env: Env, body: Record<string, unknown>) {
  const trigger = body.trigger;
  if (typeof trigger !== "string" || !(TRIGGERS as readonly string[]).includes(trigger))
    throw new AppError("invalid_trigger");
  const interval = Number(body.interval);
  if (!Number.isInteger(interval) || interval < 10 || interval > 86400)
    throw new AppError("invalid_interval");
  if (body.paused !== undefined && typeof body.paused !== "boolean")
    throw new AppError("invalid_paused");
  const alerts = body.alerts ?? [];
  if (!Array.isArray(alerts) || alerts.some((a) => typeof a !== "string"))
    throw new AppError("invalid_alerts");
  transaction(env, () => {
    exec(
      env,
      "INSERT INTO dispatcher_runs (at, trigger, interval_sec, paused, alerts) VALUES (?,?,?,?,?)",
      now(),
      trigger,
      interval,
      body.paused === true,
      JSON.stringify(alerts.slice(0, 5).map((a: string) => a.slice(0, 500))),
    );
    exec(
      env,
      "DELETE FROM dispatcher_runs WHERE id <= (SELECT MAX(id) FROM dispatcher_runs) - ?",
      KEEP,
    );
  });
  return dispatcherState(env);
}

/**
 * Last runs and when the next scheduled one is due. launchd starts the dispatcher every
 * interval seconds, so the next scheduled run is the last scheduled one plus the interval;
 * kicks and the app button run it in between without moving that clock.
 */
export function dispatcherState(env: Env) {
  const last = get<Run>(
    env,
    "SELECT at, trigger, interval_sec, paused, alerts FROM dispatcher_runs ORDER BY id DESC LIMIT 1",
  );
  const scheduled = get<Run>(
    env,
    "SELECT at, trigger, interval_sec, paused, alerts FROM dispatcher_runs WHERE trigger='schedule' ORDER BY id DESC LIMIT 1",
  );
  const recent = all<Run>(
    env,
    "SELECT at, trigger, interval_sec, paused, alerts FROM dispatcher_runs ORDER BY id DESC LIMIT 10",
  );
  const interval = last?.interval_sec ?? null;
  return {
    interval,
    last_run_at: last?.at ?? null,
    last_trigger: last?.trigger ?? null,
    /** Stopped with stop.sh on the Mac: no new tasks are handed out until Start. */
    paused: !!last?.paused,
    /** Things only the user can fix, reported by the machine in its last run. */
    alerts: JSON.parse(last?.alerts ?? "[]") as string[],
    last_scheduled_at: scheduled?.at ?? null,
    next_at:
      scheduled && interval
        ? new Date(Date.parse(scheduled.at) + interval * 1000).toISOString()
        : null,
    recent: recent.map(({ at, trigger }) => ({ at, trigger })),
  };
}
