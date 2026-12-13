import { sql } from "@/lib/db";
import { cleanSchedule, nextRunAfter, type FlowSchedule } from "@/lib/flowSchedule";

/* When the saved library updates itself from Spotify (see /api/scheduled). */

type Row = { schedule: string | null; last_run_at: number | null };

const read = () => sql("SELECT schedule, last_run_at FROM schedules WHERE name = 'library'").get() as Row | undefined;

export function getLibrarySchedule(): FlowSchedule | null {
  const row = read();
  return row?.schedule ? cleanSchedule(JSON.parse(row.schedule)) : null;
}

export function setLibrarySchedule(schedule: FlowSchedule | null) {
  sql(
    `INSERT INTO schedules (name, schedule) VALUES ('library', ?)
     ON CONFLICT(name) DO UPDATE SET schedule = excluded.schedule`
  ).run(schedule ? JSON.stringify(schedule) : null);
}

/** Whether a scheduled update is due. Never run: due right away. */
export function libraryUpdateDue(now = Date.now()): boolean {
  const schedule = getLibrarySchedule();
  const last = read()?.last_run_at ?? null;
  return schedule !== null && (last === null || nextRunAfter(schedule, last) <= now);
}

export function markLibraryUpdated(now = Date.now()) {
  sql("UPDATE schedules SET last_run_at = ? WHERE name = 'library'").run(now);
}
