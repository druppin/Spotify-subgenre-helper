"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SpotifyPlaylist } from "@/lib/spotify/client";
import { fetchPlaylistGenres, summarizeGenres, type PlaylistGenreTrack } from "@/lib/playlistGenres";
import { LIKED_SONGS_PICKER_ENTRY } from "@/lib/library";
import type { SummaryStep } from "@/lib/context";
import { PlaylistPicker } from "./PlaylistPicker";
import { CheckIcon, CloseIcon } from "./Icons";
import { TagSnapshots } from "./TagSnapshots";
import { SpotifyLink } from "./SpotifyLink";

const DEFAULT_BATCH = 10;
const MAX_BATCH = 1000;
// Batches bigger than this ask first, since each song is one AI request.
const CONFIRM_BATCH_OVER = 50;
// Songs analyzed at once. A song whose Spotify details aren't saved yet
// costs a Spotify request, so the normal cap stays modest to keep clear of
// Spotify's rate limits; the user can opt into the higher one.
const DEFAULT_CONCURRENCY = 3;
const MAX_CONCURRENCY = 8;
const RAISED_MAX_CONCURRENCY = 25;
// Per-song steps shown while analyzing, in the order they usually finish.
const STEPS: { step: SummaryStep; label: string }[] = [
  { step: "spotify", label: "Spotify" },
  { step: "lastfm", label: "Last.fm" },
  { step: "audio", label: "Audio" },
  { step: "musicbrainz", label: "MusicBrainz" },
  { step: "ai", label: "AI" },
];
// Stop a run after this many failures in a row — usually the LLM provider
// rate-limiting or rejecting the key, where carrying on just burns requests.
const MAX_CONSECUTIVE_FAILURES = 3;

type Loaded =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; tracks: PlaylistGenreTrack[] };

function usePlaylistGenres(playlistId: string | null, reloadNonce: number): Loaded {
  const [state, setState] = useState<{ key: string; loaded: Loaded } | null>(null);
  const key = `${playlistId}:${reloadNonce}`;

  useEffect(() => {
    if (!playlistId) return;
    let cancelled = false;
    fetchPlaylistGenres(playlistId)
      .then((tracks) => !cancelled && setState({ key, loaded: { status: "ready", tracks } }))
      .catch((err) => !cancelled && setState({ key, loaded: { status: "error", message: String(err.message ?? err) } }));
    return () => {
      cancelled = true;
    };
  }, [playlistId, key]);

  if (state?.key === key) return state.loaded;
  // Reloading the same playlist keeps showing what's loaded, so a run in
  // progress (which a reload would unmount) carries on.
  if (state?.key.startsWith(`${playlistId}:`) && state.loaded.status === "ready") return state.loaded;
  return { status: "loading" };
}

function Overlay({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      className="m-auto flex max-h-[85vh] w-full max-w-xl flex-col rounded-lg border border-line-strong bg-panel p-0 text-ink backdrop:bg-black/60"
    >
      <div className="flex items-center justify-between border-b border-line px-5 py-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        <button onClick={() => ref.current?.close()} className="text-muted hover:text-ink" aria-label="Close">
          <CloseIcon size={16} />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">{children}</div>
    </dialog>
  );
}

interface CommonProps {
  // Playlists whose tracks we can read: owned/collaborative, plus the source.
  // Liked Songs is offered alongside them.
  playlists: SpotifyPlaylist[];
  initialPlaylistId: string | null;
  onClose: () => void;
}

export function PlaylistGenresDialog({
  playlists,
  initialPlaylistId,
  onClose,
  onGenerateMissing,
}: CommonProps & { onGenerateMissing: (playlistId: string) => void }) {
  const [playlistId, setPlaylistId] = useState(initialPlaylistId);
  const loaded = usePlaylistGenres(playlistId, 0);

  return (
    <Overlay title="Playlist genres" onClose={onClose}>
      <PlaylistPicker
        playlists={[LIKED_SONGS_PICKER_ENTRY, ...playlists]}
        selectedId={playlistId}
        onSelect={setPlaylistId}
        placeholder="Choose a playlist…"
        fullWidth
      />

      {!playlistId ? null : loaded.status === "loading" ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : loaded.status === "error" ? (
        <p className="text-sm text-danger">{loaded.message}</p>
      ) : (
        <GenreSummary tracks={loaded.tracks} onGenerateMissing={() => onGenerateMissing(playlistId)} />
      )}
    </Overlay>
  );
}

function GenreSummary({ tracks, onGenerateMissing }: { tracks: PlaylistGenreTrack[]; onGenerateMissing: () => void }) {
  const { counts, withInfo } = summarizeGenres(tracks);
  const missing = tracks.length - withInfo;
  const max = counts[0]?.tracks ?? 1;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="text-muted">
          {withInfo} of {tracks.length} songs have genre info
        </span>
        {missing > 0 && (
          <button onClick={onGenerateMissing} className="text-xs text-ink underline underline-offset-2 hover:text-ink-2">
            Generate the {missing} missing
          </button>
        )}
      </div>

      {counts.length === 0 ? (
        <p className="text-sm text-muted">No genre info for this playlist yet.</p>
      ) : (
        <ul className="space-y-1.5">
          {counts.map(({ genre, tracks: n }) => (
            <li key={genre} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-2 text-sm">
              <span className="truncate text-ink" title={genre}>
                {genre}
              </span>
              <span className="h-2 rounded-full bg-raised">
                <span
                  className="block h-2 rounded-full bg-ink"
                  style={{ width: `${Math.max((n / max) * 100, 3)}%` }}
                />
              </span>
              <span className="w-16 text-right text-xs text-muted">
                {n} · {Math.round((n / withInfo) * 100)}%
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// songSpecific: a failure about that song alone (e.g. the AI named no
// subgenres), which doesn't count toward stopping the run.
type RunResult = { id: string; name: string; ok: boolean; detail: string; songSpecific?: boolean };
type ActiveSong = { id: string; name: string; startedAt: number; steps: SummaryStep[] };

type RunMessage =
  | { id: string; started: true }
  | { id: string; step: SummaryStep }
  | {
      id: string;
      status: number;
      body: {
        summary?: { subgenres: string[]; songConfidence: number | null };
        summaryError?: string;
        scoreError?: string;
        error?: string;
        songSpecific?: boolean;
        // Metadata-only runs: a source didn't answer, so nothing was saved.
        lookupFailed?: boolean;
      };
    }
  | { done: true };

// Reads a newline-delimited JSON response, one message at a time.
async function* readMessages(res: Response): AsyncGenerator<RunMessage> {
  if (!res.body) return;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffered += value;
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) if (line) yield JSON.parse(line);
  }
}

// MusicBrainz allows one request a second, shared by every song, so more
// than this at once only queues.
const METADATA_CONCURRENCY = 3;

/**
 * Saves songs' metadata without the AI, on its own run beside any genre
 * run, so the lookups (the slow part) get ahead of the songs being analyzed.
 */
function MetadataRun({ songs, onFinished }: { songs: PlaylistGenreTrack[]; onFinished: () => void }) {
  const [progress, setProgress] = useState<{ done: number; failed: number; total: number } | null>(null);
  const [running, setRunning] = useState(false);
  const runIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  const start = async () => {
    const runId = crypto.randomUUID();
    runIdRef.current = runId;
    const abort = new AbortController();
    abortRef.current = abort;
    setRunning(true);
    let done = 0;
    let failed = 0;
    setProgress({ done, failed, total: songs.length });
    try {
      const res = await fetch("/api/genre-runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId, trackIds: songs.map((t) => t.id), concurrency: METADATA_CONCURRENCY, metadataOnly: true }),
        signal: abort.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      for await (const message of readMessages(res)) {
        if ("done" in message) break;
        if (!("status" in message)) continue;
        done++;
        if (message.status >= 400 || message.body.lookupFailed) failed++;
        setProgress({ done, failed, total: songs.length });
      }
    } catch {
      // Stopped, or the connection dropped; what finished is saved.
    }
    runIdRef.current = null;
    setRunning(false);
    onFinished();
  };

  const stop = () => {
    if (runIdRef.current) fetch(`/api/genre-runs?runId=${runIdRef.current}`, { method: "DELETE" }).catch(() => {});
  };

  if (!running && songs.length === 0 && !progress) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {running && progress ? (
        <>
          <span className="text-ink-2">
            Fetching song info: {progress.done} of {progress.total}
            {progress.failed > 0 && ` (${progress.failed} couldn't be looked up)`}
          </span>
          <button onClick={stop} className="text-xs text-muted hover:text-danger">
            Stop
          </button>
        </>
      ) : (
        <>
          {songs.length > 0 && (
            <button
              onClick={start}
              title="Looks these songs up on Spotify, Last.fm, MusicBrainz and the audio service and saves what it finds, without the AI. Runs alongside analyzing, so later songs are ready when their turn comes."
              className="rounded-md border border-line-strong px-3 py-1 text-sm text-ink hover:border-ink-2"
            >
              Fetch info for {songs.length} {songs.length === 1 ? "song" : "songs"}
            </button>
          )}
          <span className="text-xs text-muted">
            {progress
              ? `Saved info for ${progress.done - progress.failed} of ${progress.total}.`
              : "Info for these isn't saved yet. No AI requests."}
          </span>
        </>
      )}
    </div>
  );
}

export function GenerateGenresDialog({
  playlists,
  initialPlaylistId,
  onClose,
  currentTrackId,
  sourcePlaylistId,
  onGenerated,
}: CommonProps & {
  currentTrackId: string | null;
  sourcePlaylistId: string | null;
  onGenerated: () => void;
}) {
  const [playlistId, setPlaylistId] = useState(initialPlaylistId);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [snapshotNonce, setSnapshotNonce] = useState(0);
  const loaded = usePlaylistGenres(playlistId, reloadNonce);
  const [batchSize, setBatchSize] = useState(DEFAULT_BATCH);
  const [concurrency, setConcurrency] = useState(DEFAULT_CONCURRENCY);
  const [raisedConcurrency, setRaisedConcurrency] = useState(false);
  const [refreshSources, setRefreshSources] = useState(false);
  const [keepGoing, setKeepGoing] = useState(false);
  const maxConcurrency = raisedConcurrency ? RAISED_MAX_CONCURRENCY : MAX_CONCURRENCY;
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [active, setActive] = useState<ActiveSong[]>([]);
  // Ticks while running so each song's elapsed time stays current.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const [results, setResults] = useState<RunResult[]>([]);
  const [stoppedReason, setStoppedReason] = useState<string | null>(null);
  const stopRef = useRef(false);
  const runIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Asks the server to start no more songs; ones already running finish.
  const stop = () => {
    if (stopRef.current) return;
    stopRef.current = true;
    if (runIdRef.current) fetch(`/api/genre-runs?runId=${runIdRef.current}`, { method: "DELETE" }).catch(() => {});
  };

  // Closing the overlay mid-run drops the connection, which also tells the
  // server to start no more songs.
  useEffect(
    () => () => {
      stopRef.current = true;
      abortRef.current?.abort();
    },
    []
  );

  const missing = (() => {
    if (loaded.status !== "ready") return [];
    const seen = new Set<string>();
    const list: PlaylistGenreTrack[] = [];
    for (const t of loaded.tracks) {
      if (t.subgenres || seen.has(t.id)) continue;
      seen.add(t.id);
      list.push(t);
    }
    // In the source playlist, "next" means from the song you're on onward.
    if (playlistId === sourcePlaylistId && currentTrackId) {
      const order = loaded.tracks.map((t) => t.id);
      const start = order.indexOf(currentTrackId);
      if (start > 0) {
        const position = (id: string) => (order.indexOf(id) - start + order.length) % order.length;
        list.sort((a, b) => position(a.id) - position(b.id));
      }
    }
    return list;
  })();

  // Songs to analyze whose metadata isn't saved yet, in the order they'd be analyzed.
  const missingInfo = missing.filter((t) => !t.infoSaved);

  // Songs with tags from before confidence scores, which the AI can score
  // without changing the tags.
  const unscored = (() => {
    if (loaded.status !== "ready") return [];
    const seen = new Set<string>();
    return loaded.tracks.filter((t) => t.subgenres && t.unscored && !seen.has(t.id) && seen.add(t.id));
  })();

  // Songs that already have tags, for asking the AI again (say, after the
  // music folder scan has listened to them).
  const tagged = (() => {
    if (loaded.status !== "ready") return [];
    const seen = new Set<string>();
    return loaded.tracks.filter((t) => t.subgenres && !seen.has(t.id) && seen.add(t.id));
  })();

  const clampedBatch = Math.min(Math.max(Math.round(batchSize) || 1, 1), MAX_BATCH);
  const clampedConcurrency = Math.min(Math.max(Math.round(concurrency) || 1, 1), maxConcurrency);

  const run = async (queue: PlaylistGenreTrack[], regenerate = false) => {
    stopRef.current = false;
    setRunning(true);
    setResults([]);
    setStoppedReason(null);
    let consecutiveFailures = 0;
    let anySucceeded = false;
    let done = 0;
    setActive([]);
    setProgress({ done, total: queue.length });
    const names = new Map(queue.map((t) => [t.id, t.name]));
    const runId = crypto.randomUUID();
    runIdRef.current = runId;
    const abort = new AbortController();
    abortRef.current = abort;

    // One request for the whole run: the server works through the songs in
    // parallel and streams back every song's progress. (One request per song
    // would be held to the browser's 6 connections per server.)
    const finish = (id: string, result: RunResult) => {
      setActive((prev) => prev.filter((s) => s.id !== id));
      done++;
      setProgress({ done, total: queue.length });
      setResults((prev) => [...prev, result]);
      if (result.ok) {
        anySucceeded = true;
        consecutiveFailures = 0;
      } else if (keepGoing || result.songSpecific) {
        // Neither a reason to stop nor proof the run is healthy again.
      } else if (++consecutiveFailures >= MAX_CONSECUTIVE_FAILURES && !stopRef.current) {
        stop();
        setStoppedReason(`Stopped after ${MAX_CONSECUTIVE_FAILURES} failures in a row — see the errors below.`);
      }
    };
    try {
      const res = await fetch("/api/genre-runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId, trackIds: queue.map((t) => t.id), concurrency: clampedConcurrency, refresh: refreshSources, regenerate }),
        signal: abort.signal,
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      for await (const message of readMessages(res)) {
        if ("done" in message) break;
        const name = names.get(message.id) ?? message.id;
        if ("started" in message) {
          setActive((prev) => [...prev, { id: message.id, name, startedAt: Date.now(), steps: [] }]);
        } else if ("step" in message) {
          const { id, step } = message;
          setActive((prev) => prev.map((s) => (s.id === id ? { ...s, steps: [...s.steps, step] } : s)));
        } else {
          const { id, status, body } = message;
          finish(
            id,
            status < 400 && body.summary && !body.scoreError
              ? {
                  id,
                  name,
                  ok: true,
                  detail:
                    body.summary.subgenres.join(", ") +
                    (body.summary.songConfidence !== null ? ` (${body.summary.songConfidence}% sure)` : ""),
                }
              : {
                  id,
                  name,
                  ok: false,
                  detail: body.scoreError ?? body.summaryError ?? body.error ?? `HTTP ${status}`,
                  songSpecific: body.songSpecific === true,
                }
          );
        }
      }
    } catch (err) {
      if (!abort.signal.aborted) setStoppedReason(`The run failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    runIdRef.current = null;
    setActive([]);
    if (stopRef.current && done < queue.length) setStoppedReason((r) => r ?? "Stopped.");

    setProgress((p) => (p ? { ...p, done: p.total } : p));
    setRunning(false);
    if (anySucceeded) {
      onGenerated();
      setReloadNonce((n) => n + 1);
    }
  };

  const analyzeAll = () => {
    if (!window.confirm(`Analyze all ${missing.length} songs? That's ${missing.length} AI requests.`)) return;
    run(missing);
  };

  return (
    <Overlay title="Generate genres" onClose={onClose}>
      <PlaylistPicker
        playlists={[LIKED_SONGS_PICKER_ENTRY, ...playlists]}
        selectedId={playlistId}
        onSelect={setPlaylistId}
        placeholder="Choose a playlist…"
        fullWidth
        disabled={running}
      />

      {!playlistId ? null : loaded.status === "loading" && !running ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : loaded.status === "error" ? (
        <p className="text-sm text-danger">{loaded.message}</p>
      ) : (
        <div className="space-y-4">
          {loaded.status === "ready" && (
            <p className="text-sm text-muted">
              {missing.length === 0
                ? "Every song in this playlist already has genre info."
                : `${missing.length} of ${loaded.tracks.length} songs have no genre info. Each one analyzed is one AI request.`}
              {unscored.length > 0 &&
                ` ${unscored.length} ${unscored.length === 1 ? "song has" : "songs have"} tags without confidence scores; scoring keeps their tags and is one smaller AI request each.`}
            </p>
          )}

          {(missing.length > 0 || unscored.length > 0 || tagged.length > 0) && !running && (
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-2 text-sm">
                Analyze the next
                <input
                  type="number"
                  min={1}
                  max={MAX_BATCH}
                  value={batchSize}
                  onChange={(e) => setBatchSize(Number(e.target.value))}
                  className="w-16 rounded-md border border-line-strong bg-ground px-2 py-1 text-sm outline-none focus:border-ink-2"
                />
                songs,
                <input
                  type="number"
                  min={1}
                  max={maxConcurrency}
                  value={concurrency}
                  onChange={(e) => setConcurrency(Number(e.target.value))}
                  title={`How many songs to analyze at the same time (1–${maxConcurrency}). Above about 3 rarely helps: every song waits its turn for MusicBrainz, which allows one request a second.`}
                  className="w-14 rounded-md border border-line-strong bg-ground px-2 py-1 text-sm outline-none focus:border-ink-2"
                />
                at a time
              </label>
              {clampedConcurrency > 3 && (
                <p className="basis-full text-xs text-muted">
                  More than about 3 at a time won&apos;t go much faster: every song queues for MusicBrainz, which
                  allows one request a second (roughly 12–15 songs a minute).
                </p>
              )}
              {missing.length > 0 && (
                <>
                  <button
                    onClick={() => {
                      const queue = missing.slice(0, clampedBatch);
                      if (
                        queue.length > CONFIRM_BATCH_OVER &&
                        !window.confirm(`Analyze ${queue.length} songs? That's ${queue.length} AI requests.`)
                      ) {
                        return;
                      }
                      run(queue);
                    }}
                    className="rounded-md bg-ink px-3 py-1 text-sm font-semibold text-ground"
                  >
                    Analyze {Math.min(clampedBatch, missing.length)}
                  </button>
                  <button
                    onClick={analyzeAll}
                    className="rounded-md border border-line-strong px-3 py-1 text-sm text-ink hover:border-warn hover:text-warn"
                  >
                    Analyze all {missing.length}
                  </button>
                </>
              )}
              {unscored.length > 0 && (
                <>
                  <button
                    onClick={() => {
                      const queue = unscored.slice(0, clampedBatch);
                      if (
                        queue.length > CONFIRM_BATCH_OVER &&
                        !window.confirm(`Score ${queue.length} songs? That's ${queue.length} AI requests.`)
                      ) {
                        return;
                      }
                      run(queue);
                    }}
                    className="rounded-md bg-ink px-3 py-1 text-sm font-semibold text-ground"
                  >
                    Score {Math.min(clampedBatch, unscored.length)}
                  </button>
                  <button
                    onClick={() => {
                      if (!window.confirm(`Score all ${unscored.length} songs? That's ${unscored.length} AI requests.`)) return;
                      run(unscored);
                    }}
                    className="rounded-md border border-line-strong px-3 py-1 text-sm text-ink hover:border-warn hover:text-warn"
                  >
                    Score all {unscored.length}
                  </button>
                </>
              )}
              {tagged.length > 0 && (
                <button
                  onClick={async () => {
                    if (
                      !window.confirm(
                        `Redo all ${tagged.length} songs that already have tags? That's ${tagged.length} AI requests, and each song's saved tags are replaced, including ones you edited. A snapshot of the tags is saved first, so you can compare and put them back.`
                      )
                    ) {
                      return;
                    }
                    // Never replace tags without a copy to go back to.
                    const res = await fetch("/api/tag-snapshots", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ name: "Before Redo all", playlistId, trackIds: tagged.map((t) => t.id) }),
                    }).catch(() => null);
                    if (!res?.ok) {
                      setStoppedReason("Couldn't save a snapshot of the tags first, so nothing was redone.");
                      return;
                    }
                    setSnapshotNonce((n) => n + 1);
                    run(tagged, true);
                  }}
                  title="Ask the AI again for every song that already has tags, with what's known about it now (such as what your music folder's songs sound like)."
                  className="rounded-md border border-line-strong px-3 py-1 text-sm text-ink hover:border-warn hover:text-warn"
                >
                  Redo all {tagged.length}
                </button>
              )}
              <label className="flex basis-full items-start gap-2 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={keepGoing}
                  onChange={(e) => setKeepGoing(e.target.checked)}
                  className="mt-0.5 accent-band"
                />
                <span>
                  Keep going after failures. Normally the run stops after {MAX_CONSECUTIVE_FAILURES} failures in a row
                  (usually a rate limit or a bad API key, where carrying on wastes requests). Songs the AI couldn&apos;t
                  name subgenres for never stop it.
                </span>
              </label>
              <label className="flex basis-full items-start gap-2 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={refreshSources}
                  onChange={(e) => setRefreshSources(e.target.checked)}
                  className="mt-0.5 accent-band"
                />
                <span>
                  Pull the latest MusicBrainz data (and Last.fm and audio info) instead of what&apos;s saved. Slower:
                  saved artist and album lookups are skipped. Regenerate on a single song always does this.
                </span>
              </label>
              <label className="flex basis-full items-start gap-2 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={raisedConcurrency}
                  onChange={(e) => {
                    setRaisedConcurrency(e.target.checked);
                    if (!e.target.checked) setConcurrency((c) => Math.min(c, MAX_CONCURRENCY));
                  }}
                  className="mt-0.5 accent-band"
                />
                <span>
                  Allow up to {RAISED_MAX_CONCURRENCY} at a time (normally {MAX_CONCURRENCY}). Songs whose Spotify info
                  isn&apos;t saved yet each cost a Spotify request, so this can send Spotify more requests at once than
                  expected and risk getting the app temporarily blocked.
                </span>
              </label>
            </div>
          )}

          {loaded.status === "ready" && (
            <MetadataRun key={playlistId} songs={missingInfo} onFinished={() => setReloadNonce((n) => n + 1)} />
          )}

          {!progress && stoppedReason && <p className="text-xs text-warn">{stoppedReason}</p>}
          {progress && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="truncate text-ink-2">
                  {running
                    ? `Analyzed ${progress.done} of ${progress.total}`
                    : `Done — ${results.filter((r) => r.ok).length} of ${results.length} succeeded.`}
                </span>
                {running && (
                  <button
                    onClick={stop}
                    className="flex-shrink-0 text-xs text-muted hover:text-danger"
                  >
                    {active.length > 1 ? "Stop after these" : "Stop after this one"}
                  </button>
                )}
              </div>
              <div className="h-1.5 rounded-full bg-raised">
                <div
                  className="h-1.5 rounded-full bg-ink transition-[width]"
                  style={{ width: `${(progress.done / progress.total) * 100}%` }}
                />
              </div>
              {stoppedReason && <p className="text-xs text-warn">{stoppedReason}</p>}
            </div>
          )}

          {active.length > 0 && (
            <ul className="space-y-2">
              {active.map((song) => (
                <li key={song.id} className="rounded-md border border-line bg-ground/60 px-3 py-2">
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-ink">{song.name}</span>
                      <SpotifyLink uri={`spotify:track:${song.id}`} />
                    </span>
                    <span className="flex-shrink-0 text-xs tabular-nums text-muted">
                      {Math.max(0, Math.floor((now - song.startedAt) / 1000))}s
                    </span>
                  </div>
                  <div className="mt-1.5 h-1 rounded-full bg-raised">
                    <div
                      className="h-1 rounded-full bg-ink transition-[width]"
                      style={{ width: `${(song.steps.length / STEPS.length) * 100}%` }}
                    />
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px]">
                    {STEPS.map(({ step, label }) => {
                      const finished = song.steps.includes(step);
                      // The AI only starts once every source is in.
                      const working = !finished && (step === "ai" ? song.steps.length === STEPS.length - 1 : step === "spotify" || song.steps.includes("spotify"));
                      return (
                        <span
                          key={step}
                          className={finished ? "text-ok" : working ? "animate-pulse text-ink-2" : "text-faint"}
                        >
                          {finished ? <CheckIcon size={11} className="inline align-[-1px]" /> : "·"} {label}
                        </span>
                      );
                    })}
                  </div>
                </li>
              ))}
            </ul>
          )}

          {loaded.status === "ready" && playlistId && (
            <TagSnapshots
              playlistId={playlistId}
              trackIds={[...new Set(loaded.tracks.map((t) => t.id))]}
              disabled={running}
              reloadNonce={snapshotNonce}
              onRestored={() => {
                onGenerated();
                setReloadNonce((n) => n + 1);
              }}
            />
          )}

          {results.length > 0 && (
            <ul className="space-y-1 text-xs">
              {results.map((r, i) => (
                <li key={`${r.id}-${i}`} className="flex gap-2">
                  <span className={`mt-px ${r.ok ? "text-ok" : "text-danger"}`}>{r.ok ? <CheckIcon size={13} /> : <CloseIcon size={13} />}</span>
                  <span className="min-w-0 flex-1">
                    <span className="text-ink">{r.name}</span>{" "}
                    <span className={r.ok ? "text-muted" : "text-danger"}>— {r.detail}</span>
                  </span>
                  <SpotifyLink uri={`spotify:track:${r.id}`} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Overlay>
  );
}
