import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanSchedule, nextRunAfter } from "./flowSchedule.ts";

// A Wednesday, 10:30 local time.
const wed = new Date(2026, 11, 9, 10, 30).getTime();

test("every N minutes counts from the last run", () => {
  assert.equal(nextRunAfter({ every: "minutes", minutes: 5 }, wed), wed + 5 * 60_000);
});

test("daily runs at the time today, or tomorrow once it's passed", () => {
  assert.equal(nextRunAfter({ every: "day", time: "12:00" }, wed), new Date(2026, 11, 9, 12, 0).getTime());
  assert.equal(nextRunAfter({ every: "day", time: "09:00" }, wed), new Date(2026, 11, 10, 9, 0).getTime());
});

test("weekly runs on the next matching day", () => {
  // Monday 08:00 after a Wednesday: the following Monday.
  assert.equal(nextRunAfter({ every: "week", day: 1, time: "08:00" }, wed), new Date(2026, 11, 14, 8, 0).getTime());
  // Wednesday, later today.
  assert.equal(nextRunAfter({ every: "week", day: 3, time: "11:00" }, wed), new Date(2026, 11, 9, 11, 0).getTime());
  // Wednesday, earlier today: next week.
  assert.equal(nextRunAfter({ every: "week", day: 3, time: "10:00" }, wed), new Date(2026, 11, 16, 10, 0).getTime());
});

test("requests are cleaned to known schedules", () => {
  assert.deepEqual(cleanSchedule({ every: "minutes", minutes: 1 }), { every: "minutes", minutes: 5 });
  assert.equal(cleanSchedule({ every: "day", time: "25:00" }), null);
  assert.equal(cleanSchedule({ every: "week", day: 7, time: "08:00" }), null);
  assert.equal(cleanSchedule(null), null);
});
