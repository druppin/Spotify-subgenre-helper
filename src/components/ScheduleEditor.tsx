"use client";

import { useId } from "react";
import type { FlowSchedule } from "@/lib/flowSchedule";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** When something runs by itself: off, every N minutes, daily or weekly at a time. */
export function ScheduleEditor({
  label = "Run by itself",
  schedule,
  onChange,
}: {
  label?: string;
  schedule: FlowSchedule | null;
  onChange: (schedule: FlowSchedule | null) => void;
}) {
  const id = useId();
  const time = schedule && schedule.every !== "minutes" ? schedule.time : "09:00";
  const field = "rounded-md border border-line-strong bg-ground px-2 py-1 text-[13px]";
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      <select
        id={id}
        value={schedule?.every ?? "off"}
        onChange={(e) => {
          const every = e.target.value;
          onChange(
            every === "minutes"
              ? { every, minutes: 60 }
              : every === "day"
                ? { every, time }
                : every === "week"
                  ? { every, day: 1, time }
                  : null
          );
        }}
        className={field}
      >
        <option value="off">Off</option>
        <option value="minutes">Every few minutes</option>
        <option value="day">Every day</option>
        <option value="week">Every week</option>
      </select>
      {schedule?.every === "minutes" && (
        <label className="flex items-center gap-1.5">
          every
          <input
            type="number"
            min={5}
            defaultValue={schedule.minutes}
            onBlur={(e) => onChange({ every: "minutes", minutes: Math.max(5, Number(e.target.value) || 5) })}
            aria-label="Minutes between runs"
            className={`${field} w-16`}
          />
          min
        </label>
      )}
      {schedule?.every === "week" && (
        <select
          value={schedule.day}
          onChange={(e) => onChange({ ...schedule, day: Number(e.target.value) })}
          aria-label="Day of the week"
          className={field}
        >
          {DAYS.map((d, i) => (
            <option key={d} value={i}>
              {d}
            </option>
          ))}
        </select>
      )}
      {schedule && schedule.every !== "minutes" && (
        <input
          type="time"
          defaultValue={schedule.time}
          onBlur={(e) => e.target.value && onChange({ ...schedule, time: e.target.value })}
          aria-label="Time of day"
          className={field}
        />
      )}
      {schedule && <span className="w-full text-[12px] text-muted">Runs while Trackdiver is open.</span>}
    </div>
  );
}
