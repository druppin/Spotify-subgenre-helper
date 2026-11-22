"use client";

import { useEffect } from "react";
import { useDisplayPrefs } from "@/lib/displayPrefs";

// Gives the page's own loading a head start.
const FIRST_DELAY_MS = 15_000;
const MORE_LEFT_MS = 2_000;
// Something else is looking songs up; check back soon.
const BUSY_MS = 30_000;
// Nothing left: check now and then for songs added since.
const ALL_DONE_MS = 10 * 60_000;
// Not logged in, Spotify blocked, a server error.
const FAILED_MS = 5 * 60_000;

/** While the app is open, keeps asking the server to save more songs' metadata (see prefetch.ts). */
export function BackgroundPrefetch() {
  const { prefetch } = useDisplayPrefs();
  useEffect(() => {
    if (!prefetch) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      let wait = ALL_DONE_MS;
      try {
        const res = await fetch("/api/prefetch", { method: "POST" });
        const body = await res.json();
        if (!res.ok) wait = FAILED_MS;
        else if (body.busy) wait = BUSY_MS;
        else if (body.remaining > 0) wait = MORE_LEFT_MS;
      } catch {
        wait = FAILED_MS;
      }
      if (!stopped) timer = setTimeout(tick, wait);
    };
    timer = setTimeout(tick, FIRST_DELAY_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [prefetch]);
  return null;
}
