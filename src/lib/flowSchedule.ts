// Flow schedules (see flows.ts). No database or Spotify here, so the
// Flows view and the tests can use it too.

// When a flow runs by itself. Times are "HH:MM" in the computer's time zone;
// day is 0 (Sunday) to 6.
export type FlowSchedule =
  | { every: "minutes"; minutes: number }
  | { every: "day"; time: string }
  | { every: "week"; day: number; time: string };

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A schedule from a request, or null for none (or one that doesn't make sense). */
export function cleanSchedule(raw: unknown): FlowSchedule | null {
  const s = raw as Partial<Record<string, unknown>> | null;
  if (!s || typeof s !== "object") return null;
  if (s.every === "minutes") {
    const minutes = Math.round(Number(s.minutes));
    // At least 5 minutes, so it can't hammer Spotify; at most a week.
    return Number.isFinite(minutes) ? { every: "minutes", minutes: Math.min(Math.max(minutes, 5), 10080) } : null;
  }
  if (typeof s.time !== "string" || !TIME.test(s.time)) return null;
  if (s.every === "day") return { every: "day", time: s.time };
  const day = Number(s.day);
  if (s.every === "week" && Number.isInteger(day) && day >= 0 && day <= 6) return { every: "week", day, time: s.time };
  return null;
}

/** The first time the schedule says to run after `from` (ms). */
export function nextRunAfter(schedule: FlowSchedule, from: number): number {
  if (schedule.every === "minutes") return from + schedule.minutes * 60_000;
  const [h, m] = schedule.time.split(":").map(Number);
  const next = new Date(from);
  next.setHours(h, m, 0, 0);
  const step = schedule.every === "day" ? 1 : 7;
  if (schedule.every === "week") next.setDate(next.getDate() + ((schedule.day - next.getDay() + 7) % 7));
  while (next.getTime() <= from) next.setDate(next.getDate() + step);
  return next.getTime();
}
