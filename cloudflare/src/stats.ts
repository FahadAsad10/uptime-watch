// Uptime numbers and incident state. A port of stats.py.

export const FAILS_TO_ALERT = 2; // one failed check can be a blip; two in a row (10 minutes) is an outage

export interface Check {
  t: number;
  ok: boolean;
  ms: number;
}

export function uptime(checks: Check[], since: number): number | null {
  const window = checks.filter((c) => c.t >= since);
  if (!window.length) return null;
  return Math.round((10000 * window.filter((c) => c.ok).length) / window.length) / 100;
}

export const dayOf = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

/** The last `days` UTC days, oldest first. */
export function lastDays(days: number, now: number): string[] {
  const today = Math.floor(now / 86400) * 86400;
  return Array.from({ length: days }, (_, i) => dayOf(today - (days - 1 - i) * 86400));
}

export type State = "new" | "up" | "down";

/** Returns [new state, new fail streak, event] where event is "down", "up" or null. */
export function nextState(prev: State, failsInRow: number, ok: boolean): [State, number, "down" | "up" | null] {
  if (ok) return ["up", 0, prev === "down" ? "up" : null];
  const streak = failsInRow + 1;
  if (prev !== "down" && streak >= FAILS_TO_ALERT) return ["down", streak, "down"];
  return [prev, streak, null];
}

export function durationText(seconds: number): string {
  const total = Math.max(1, Math.round(seconds / 60));
  if (total < 60) return `${total} min`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
