import { execFile } from "child_process";
import { existsSync, watch, type FSWatcher } from "fs";
import { mkdir, readdir, rename, stat, writeFile } from "fs/promises";
import path from "path";
import { promisify } from "util";
import { Worker } from "worker_threads";
import { DATA_DIR } from "@/lib/dataDir";
import { sql, transaction } from "@/lib/db";
import { dipsFromSlices, mixDensity, spotifyIdFromTag, type AudioMeasures, type MixDensity } from "@/lib/mixDensity";
import { getSetting } from "@/lib/settings";
import { distinctiveTags, EMBEDDING_SIZE, playlistCohesion, playlistFits, scaler, similarities, songFits, soundGroups, soundsLike, type SoundsLike } from "@/lib/soundsLike";

/*
 * Mix density from the user's own audio files. A scan walks the music
 * folder, reads each file's SPOTIFY_ID tag (set by the user's download
 * tool), then measures one file per song with ffmpeg. Both steps skip
 * files that haven't changed since the last scan. Off until a music folder
 * is set, and needs ffmpeg on the PATH. Once the user downloads the sound
 * model, a scan also has it listen to each song (see soundsLike.ts). The
 * folder is watched, so songs added to it are scanned without asking.
 */

const run = promisify(execFile);
const AUDIO_EXTENSIONS = new Set([".mp3", ".flac", ".m4a", ".ogg", ".opus", ".wav", ".aiff", ".aif"]);
// Files measured at once; each runs five ffmpegs side by side.
const PARALLEL = 2;
// Discogs-EffNet, free for non-commercial use (CC BY-NC-SA 4.0), so it's
// downloaded on request rather than shipped.
const MODEL_URL = "https://essentia.upf.edu/models/feature-extractors/discogs-effnet/discogs-effnet-bsdynamic-1.onnx";
const MODEL_PATH = path.join(DATA_DIR, "models", "discogs-effnet-bsdynamic-1.onnx");
// Patches per model run.
// How long the folder must stay still before a watched change is scanned,
// so a download or a batch of new files is scanned once, whole.
const SETTLE_MS = 10_000;

export interface LocalAudioProgress {
  phase: "idle" | "downloading" | "scanning" | "measuring" | "listening" | "done" | "error";
  // Audio files found, and how many of them have had their tags read.
  files: number;
  scanned: number;
  toMeasure: number;
  measured: number;
  toListen: number;
  listened: number;
  error: string | null;
}

type Waiting = { resolve: (embedding: Float32Array | null) => void; reject: (err: Error) => void };

// On globalThis so the status route sees the job the scan route started.
const holder = globalThis as typeof globalThis & {
  __localAudio?: {
    progress: LocalAudioProgress;
    ffmpeg?: boolean;
    // The thread the sound model listens on (embedWorker.ts), and its
    // unanswered requests by id. Kept here with it, so a reloaded module
    // still gets the answers to requests sent before.
    listener?: { worker: Worker; waiting: Map<number, Waiting>; nextId: number };
    watched?: { folder: string; watcher: FSWatcher };
    settleTimer?: NodeJS.Timeout;
  };
};
const IDLE: LocalAudioProgress = { phase: "idle", files: 0, scanned: 0, toMeasure: 0, measured: 0, toListen: 0, listened: 0, error: null };
holder.__localAudio ??= { progress: IDLE };
const state = holder.__localAudio;

export function getLocalAudioProgress(): LocalAudioProgress {
  return state.progress;
}

/** Whether ffmpeg and ffprobe can be run; checked once per server start. */
export async function ffmpegAvailable(): Promise<boolean> {
  if (state.ffmpeg === undefined) {
    const works = (tool: string) => run(tool, ["-version"]).then(() => true, () => false);
    state.ffmpeg = (await works("ffmpeg")) && (await works("ffprobe"));
  }
  return state.ffmpeg;
}

export function localAudioCounts(): { files: number; matched: number; measured: number; listened: number } {
  const row = sql(
    `SELECT (SELECT count(*) FROM local_files) AS files,
            (SELECT count(DISTINCT track_id) FROM local_files WHERE track_id IS NOT NULL) AS matched,
            (SELECT count(*) FROM track_audio WHERE dip_db IS NOT NULL) AS measured,
            (SELECT count(*) FROM track_audio WHERE length(embedding) > 0) AS listened`
  ).get() as { files: number; matched: number; measured: number; listened: number };
  return { ...row };
}

/** Whether the sound model has been downloaded. */
export function soundModelReady(): boolean {
  return existsSync(MODEL_PATH);
}

/**
 * Starts a scan of the music folder unless one is running, first
 * downloading the sound model if asked; progress shows in
 * getLocalAudioProgress.
 */
export function startLocalAudioScan(downloadModel = false): void {
  if (!["idle", "done", "error"].includes(state.progress.phase)) return;
  const folder = getSetting("MUSIC_FOLDER");
  state.progress = { ...IDLE, phase: downloadModel && !soundModelReady() ? "downloading" : "scanning" };
  void (async () => {
    if (!folder) throw new Error("No music folder is set.");
    if (!(await ffmpegAvailable())) throw new Error("ffmpeg isn't installed, or isn't on the PATH.");
    if (state.progress.phase === "downloading") await fetchSoundModel();
    state.progress.phase = "scanning";
    await scanFolder(folder);
    await measureChanged();
    if (soundModelReady()) await listenToChanged();
    state.progress.phase = "done";
  })().catch((err) => {
    console.error("Music folder scan failed:", err);
    state.progress = { ...state.progress, phase: "error", error: err instanceof Error ? err.message : String(err) };
  });
}

/**
 * Watches the music folder (stopping any watch on a previous one) and scans
 * once it has settled after audio files change. Called at server start and
 * when the folder setting is saved.
 */
export function watchMusicFolder(): void {
  const folder = getSetting("MUSIC_FOLDER") ?? null;
  if (state.watched?.folder === folder) return;
  state.watched?.watcher.close();
  state.watched = undefined;
  if (!folder) return;
  const scanWhenSettled = () => {
    clearTimeout(state.settleTimer);
    state.settleTimer = setTimeout(async () => {
      // A scan still running would miss this change: try again after it.
      if (!["idle", "done", "error"].includes(state.progress.phase)) return scanWhenSettled();
      if (await ffmpegAvailable()) startLocalAudioScan();
    }, SETTLE_MS);
  };
  try {
    const watcher = watch(folder, { recursive: true }, (_event, name) => {
      // Folder renames and deletes come without an audio extension, and can take songs with them.
      if (name && path.extname(name) && !AUDIO_EXTENSIONS.has(path.extname(name).toLowerCase())) return;
      scanWhenSettled();
    });
    watcher.on("error", (err) => {
      console.warn(`Stopped watching the music folder ${folder}:`, err.message);
      watcher.close();
      if (state.watched?.watcher === watcher) state.watched = undefined;
    });
    state.watched = { folder, watcher };
  } catch (err) {
    console.warn(`Couldn't watch the music folder ${folder}:`, err instanceof Error ? err.message : err);
  }
}

async function scanFolder(folder: string) {
  const files: { path: string; mtimeMs: number }[] = [];
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
    const full = path.join(entry.parentPath, entry.name);
    files.push({ path: full, mtimeMs: Math.round((await stat(full)).mtimeMs) });
  }
  state.progress.files = files.length;

  const known = new Map(
    (sql("SELECT path, mtime_ms FROM local_files").all() as { path: string; mtime_ms: number }[]).map((r) => [r.path, r.mtime_ms])
  );
  const changed = files.filter((f) => known.get(f.path) !== f.mtimeMs);
  state.progress.scanned = files.length - changed.length;
  await inParallel(changed, async (file) => {
    const trackId = await readSpotifyId(file.path).catch(() => null);
    sql("INSERT OR REPLACE INTO local_files (path, mtime_ms, track_id) VALUES (?, ?, ?)").run(file.path, file.mtimeMs, trackId);
    state.progress.scanned++;
  });

  // Files that are gone, or outside a newly chosen folder.
  const present = new Set(files.map((f) => f.path));
  transaction(() => {
    for (const p of known.keys()) if (!present.has(p)) sql("DELETE FROM local_files WHERE path = ?").run(p);
  });
}

async function readSpotifyId(file: string): Promise<string | null> {
  const { stdout } = await run("ffprobe", ["-v", "quiet", "-show_entries", "format_tags:stream_tags", "-of", "json", file]);
  const parsed = JSON.parse(stdout) as { format?: { tags?: Record<string, string> }; streams?: { tags?: Record<string, string> }[] };
  // Tag names vary in case between formats (ID3 TXXX, Vorbis comments).
  for (const tags of [parsed.format?.tags, ...(parsed.streams ?? []).map((s) => s.tags)]) {
    for (const [name, value] of Object.entries(tags ?? {})) {
      if (name.toUpperCase() === "SPOTIFY_ID") return spotifyIdFromTag(value);
    }
  }
  return null;
}

async function measureChanged() {
  // One file per song: the first by path, unless it's already measured as is.
  const todo = sql(
    `SELECT f.track_id, f.path, f.mtime_ms FROM local_files f
     LEFT JOIN track_audio a ON a.track_id = f.track_id
     WHERE f.track_id IS NOT NULL
       AND f.path = (SELECT min(path) FROM local_files WHERE track_id = f.track_id)
       AND (a.track_id IS NULL OR a.path != f.path OR a.mtime_ms != f.mtime_ms)`
  ).all() as { track_id: string; path: string; mtime_ms: number }[];
  state.progress.phase = "measuring";
  state.progress.toMeasure = todo.length;
  await inParallel(todo, async (row) => {
    const m = await measureFile(row.path).catch((err) => {
      console.warn(`Couldn't measure ${row.path}:`, err instanceof Error ? err.message : err);
      return null;
    });
    sql(
      `INSERT OR REPLACE INTO track_audio (track_id, path, mtime_ms, dip_db, gap_share, sub_db, mid_db, flatness, measured_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(row.track_id, row.path, row.mtime_ms, m?.dipDb ?? null, m?.gapShare ?? null, m?.subDb ?? null, m?.midDb ?? null, m?.flatness ?? null, Date.now());
    state.progress.measured++;
  });
}

/**
 * Measures one minute from 35% into the file, usually past the intro and
 * in a drop. Null when the file is too short or silent to say.
 */
async function measureFile(file: string): Promise<AudioMeasures | null> {
  const { stdout } = await run("ffprobe", ["-v", "quiet", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  const start = String((Number(stdout) || 0) * 0.35);
  const window = ["-nostdin", "-hide_banner", "-ss", start, "-t", "60", "-i", file];

  const rms = async (filters: string) => {
    const { stderr } = await ffmpeg([...window, "-af", `${filters}astats=measure_overall=RMS_level:measure_perchannel=none`, "-f", "null", "-"]);
    const value = stderr.split("Overall").at(-1)?.match(/RMS level dB: (-?[\d.]+|-inf)/)?.[1];
    return value === undefined || value === "-inf" ? null : Number(value);
  };
  const metadata = async (filters: string, key: string) => {
    const { stdout } = await ffmpeg([...window, "-ac", "1", "-af", `${filters},ametadata=print:file=-`, "-f", "null", "-"]);
    return [...stdout.matchAll(new RegExp(`${key}=(-?[\\d.]+)`, "g"))].map((m) => Number(m[1]));
  };

  const [overall, sub, mid, slices, flatness] = await Promise.all([
    rms(""),
    rms("lowpass=f=100,"),
    rms("highpass=f=200,lowpass=f=2000,"),
    // Loudness of each 1102-sample slice (25 ms at 44.1 kHz), as the
    // reference numbers in mixDensity.ts were measured.
    metadata(
      "asetnsamples=n=1102,astats=metadata=1:reset=1:measure_perchannel=RMS_level:measure_overall=none",
      "lavfi.astats.1.RMS_level"
    ),
    metadata("aspectralstats=measure=flatness", "lavfi.aspectralstats.1.flatness"),
  ]);
  const dips = dipsFromSlices(slices);
  // Below -60 dB the window is effectively silence.
  if (overall === null || overall < -60 || sub === null || mid === null || !dips || flatness.length === 0) return null;
  return {
    ...dips,
    subDb: sub - overall,
    midDb: mid - overall,
    flatness: flatness.reduce((a, b) => a + b, 0) / flatness.length,
  };
}

function ffmpeg(args: string[]) {
  // Per-slice metadata runs to a few hundred KB.
  return run("ffmpeg", args, { maxBuffer: 64 * 1024 * 1024 });
}

async function inParallel<T>(items: T[], fn: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker));
}

async function fetchSoundModel() {
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`Couldn't download the sound model (HTTP ${res.status}).`);
  const body = Buffer.from(await res.arrayBuffer());
  // The model's server has been seen to cut downloads short.
  const expected = Number(res.headers.get("content-length"));
  if (expected && body.length !== expected) throw new Error("The sound model download was cut short. Try again.");
  await mkdir(path.dirname(MODEL_PATH), { recursive: true });
  await writeFile(`${MODEL_PATH}.part`, body);
  await rename(`${MODEL_PATH}.part`, MODEL_PATH);
}

function listener() {
  if (state.listener) return state.listener;
  const worker = new Worker(new URL("./embedWorker.ts", import.meta.url), { workerData: { modelPath: MODEL_PATH } });
  const thread = { worker, waiting: new Map<number, Waiting>(), nextId: 0 };
  worker.on("message", ({ id, embedding, error }: { id: number; embedding?: Float32Array | null; error?: string }) => {
    const request = thread.waiting.get(id);
    thread.waiting.delete(id);
    if (error !== undefined) request?.reject(new Error(error));
    else request?.resolve(embedding ?? null);
  });
  // A crashed thread fails what it was doing; the next song starts a new one.
  const fail = (err: Error) => {
    if (state.listener === thread) state.listener = undefined;
    for (const request of thread.waiting.values()) request.reject(err);
    thread.waiting.clear();
  };
  worker.on("error", fail);
  worker.on("exit", (code) => fail(new Error(`The listening thread stopped (exit code ${code}).`)));
  // Doesn't keep the server running on its own.
  worker.unref();
  state.listener = thread;
  return thread;
}

/** The sound model's numbers for a whole file (see embedWorker.ts), worked out off the main thread. */
function embedFile(file: string): Promise<Float32Array | null> {
  return new Promise((resolve, reject) => {
    const thread = listener();
    const id = thread.nextId++;
    thread.waiting.set(id, { resolve, reject });
    thread.worker.postMessage({ id, file });
  });
}

// Songs measured since the model last listened (a changed file is measured
// afresh, which clears its embedding).
async function listenToChanged() {
  const todo = sql("SELECT track_id, path FROM track_audio WHERE embedding IS NULL").all() as { track_id: string; path: string }[];
  state.progress.phase = "listening";
  state.progress.toListen = todo.length;
  for (const row of todo) {
    const embedding = await embedFile(row.path).catch((err) => {
      console.warn(`Couldn't listen to ${row.path}:`, err instanceof Error ? err.message : err);
      return null;
    });
    const blob = embedding ? new Uint8Array(embedding.buffer) : new Uint8Array();
    sql("UPDATE track_audio SET embedding = ? WHERE track_id = ?").run(blob, row.track_id);
    state.progress.listened++;
  }
}

function embeddings() {
  const rows = sql("SELECT track_id, embedding FROM track_audio WHERE length(embedding) > 0").all() as {
    track_id: string;
    embedding: Uint8Array;
  }[];
  return new Map(rows.map((r) => [r.track_id, new Float32Array(r.embedding.buffer.slice(r.embedding.byteOffset, r.embedding.byteOffset + r.embedding.byteLength))]));
}

// Each song's playlists, as { id, name, excluded }.
function playlistsBySong() {
  const playlistsOf = new Map<string, { id: string; name: string; excluded: boolean }[]>();
  for (const row of sql(
    `SELECT DISTINCT t.id AS track_id, p.id, p.name, x.place_id IS NOT NULL AS excluded FROM place_tracks pt
     JOIN places p ON p.id = pt.place_id JOIN tracks t ON t.uri = pt.track_uri
     LEFT JOIN sounds_like_excluded x ON x.place_id = p.id
     WHERE p.kind = 'playlist' AND p.name IS NOT NULL`
  ).all() as { track_id: string; id: string; name: string; excluded: number }[]) {
    const list = playlistsOf.get(row.track_id) ?? [];
    list.push({ id: row.id, name: row.name, excluded: row.excluded === 1 });
    playlistsOf.set(row.track_id, list);
  }
  return playlistsOf;
}

/** The playlists of the songs that sound most like this one, if its file has been listened to. */
export function getSoundsLike(trackId: string): SoundsLike | null {
  if (!getSetting("MUSIC_FOLDER")) return null;
  const all = embeddings();
  const target = all.get(trackId);
  if (!target) return null;
  const playlistsOf = playlistsBySong();
  // Every other song in a playlist that counts; songs in none have no vote.
  const library = [...all]
    .filter(([id]) => id !== trackId)
    .map(([id, embedding]) => ({ embedding, playlists: (playlistsOf.get(id) ?? []).filter((p) => !p.excluded).map((p) => p.name) }))
    .filter((song) => song.playlists.length > 0);
  return soundsLike(target, library);
}

export interface SoundsLikePlaylist {
  id: string;
  name: string;
  songs: number;
  // Songs whose file has been listened to; only these are scored.
  listened: number;
  cohesion: number | null;
  excluded: boolean;
}

// Scaled against every song in any playlist, excluded or not, so a
// playlist's scores don't change when another is turned off.
function scaledLibrary() {
  const all = embeddings();
  const playlistsOf = playlistsBySong();
  const scaled = scaler([...playlistsOf.keys()].flatMap((id) => (all.has(id) ? [{ embedding: all.get(id)! }] : [])));
  return { all, playlistsOf, scaled };
}

/** Every playlist, with how alike its songs sound and whether it counts for "Sounds like". */
export function getSoundsLikePlaylists(): SoundsLikePlaylist[] {
  const { all, playlistsOf, scaled } = scaledLibrary();
  const byPlaylist = new Map<string, SoundsLikePlaylist & { vectors: Float64Array[] }>();
  for (const [trackId, playlists] of playlistsOf) {
    const embedding = all.get(trackId);
    const vector = embedding && scaled(embedding);
    for (const p of playlists) {
      const entry = byPlaylist.get(p.id) ?? { ...p, songs: 0, listened: 0, cohesion: null, vectors: [] };
      entry.songs++;
      if (vector) {
        entry.listened++;
        entry.vectors.push(vector);
      }
      byPlaylist.set(p.id, entry);
    }
  }
  return [...byPlaylist.values()]
    .map(({ vectors, ...p }) => ({ ...p, cohesion: playlistCohesion(vectors) }))
    .sort((a, b) => (b.cohesion ?? -1) - (a.cohesion ?? -1) || a.name.localeCompare(b.name));
}

function dotWith(a: Float64Array, b: Float64Array) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export interface SoundsLikeSong {
  trackId: string;
  name: string;
  artists: string;
  // Null for songs not listened to yet, which are listed last.
  fit: number | null;
  closest: string | null;
  group: number | null;
  // A counted playlist it isn't in that it sounds clearly more like (by 1 point or more) than any it is in.
  betterHome: { name: string; fit: number } | null;
  tags: string[];
  density: { label: string; sparseness: number } | null;
}

export interface SoundsLikePlaylistDetail {
  id: string;
  name: string;
  excluded: boolean;
  cohesion: number | null;
  // label: tags more common in this group than the rest; mix: sparser or denser than the playlist, when clearly so.
  groups: { label: string; size: number; cohesion: number | null; examples: string[]; mix: "sparser" | "denser" | null }[];
  songs: SoundsLikeSong[];
}

/** Why a playlist's songs do or don't sound alike: each song's fit, the groups it holds, and better homes for odd ones out. */
export function getSoundsLikePlaylistDetail(placeId: string): SoundsLikePlaylistDetail | null {
  const place = sql("SELECT p.name, x.place_id IS NOT NULL AS excluded FROM places p LEFT JOIN sounds_like_excluded x ON x.place_id = p.id WHERE p.id = ? AND p.kind = 'playlist'").get(placeId) as
    | { name: string | null; excluded: number }
    | undefined;
  if (!place) return null;
  const { all, playlistsOf, scaled } = scaledLibrary();
  const vectorOf = new Map([...playlistsOf.keys()].flatMap((id) => (all.has(id) ? [[id, scaled(all.get(id)!)] as const] : [])));

  // Each counted playlist's summed vectors, for better homes.
  const sums = new Map<string, { id: string; name: string; sum: Float64Array; size: number }>();
  for (const [trackId, playlists] of playlistsOf) {
    const v = vectorOf.get(trackId);
    if (!v) continue;
    for (const p of playlists) {
      if (p.excluded || p.id === placeId) continue;
      const entry = sums.get(p.id) ?? { id: p.id, name: p.name, sum: new Float64Array(v.length), size: 0 };
      for (let i = 0; i < v.length; i++) entry.sum[i] += v[i];
      entry.size++;
      sums.set(p.id, entry);
    }
  }

  const memberIds = [...playlistsOf].filter(([, ps]) => ps.some((p) => p.id === placeId)).map(([id]) => id);
  const listened = memberIds.filter((id) => vectorOf.has(id));
  const vectors = listened.map((id) => vectorOf.get(id)!);
  const sim = similarities(vectors);
  const fits = songFits(sim);
  const groupOf = soundGroups(vectors, sim);

  const info = new Map<string, { name: string; artists: string }>();
  const tagsOf = new Map<string, string[]>();
  for (const id of memberIds) {
    const row = sql("SELECT name, artists FROM tracks WHERE id = ? LIMIT 1").get(id) as { name: string; artists: string } | undefined;
    info.set(id, { name: row?.name ?? id, artists: row ? (JSON.parse(row.artists) as string[]).join(", ") : "" });
    tagsOf.set(id, (sql("SELECT genre FROM track_genre_tags WHERE track_id = ? ORDER BY position").all(id) as { genre: string }[]).map((t) => t.genre));
  }

  const scoredIndex = new Map(listened.map((id, i) => [id, i]));
  const songs: SoundsLikeSong[] = memberIds.map((id) => {
    const i = scoredIndex.get(id);
    const density = getMixDensity(id);
    const base = { trackId: id, ...info.get(id)!, tags: tagsOf.get(id)!.slice(0, 3), density: density && { label: density.label, sparseness: density.sparseness } };
    if (i === undefined) return { ...base, fit: null, closest: null, group: null, betterHome: null };
    const { fit, closest } = fits[i];
    // A playlist it isn't in, and only when it beats the best one it is in
    // (this or another): a catch-all's song already filed elsewhere gets no hint.
    const isIn = (p: { id: string }) => playlistsOf.get(id)!.some((m) => m.id === p.id);
    const candidates = [...sums.values()];
    // Under 5 listened songs, a playlist's average is too jumpy to suggest.
    const home = playlistFits(vectors[i], candidates.filter((p) => !isIn(p) && p.size >= 5).map((p) => ({ ...p, member: false })))[0];
    const bestOwn = Math.max(fit, ...playlistFits(vectors[i], candidates.filter(isIn).map((p) => ({ ...p, member: true }))).map((p) => p.fit));
    return {
      ...base,
      fit,
      closest: closest >= 0 ? info.get(listened[closest])!.name : null,
      group: groupOf[i],
      betterHome: home && home.fit >= bestOwn + 1 ? home : null,
    };
  });
  songs.sort((a, b) => (b.fit ?? -Infinity) - (a.fit ?? -Infinity) || a.name.localeCompare(b.name));

  const groupCount = listened.length ? Math.max(...groupOf) + 1 : 0;
  const sparseness = (ids: string[]) => {
    const known = ids.flatMap((id) => songs.find((s) => s.trackId === id)?.density?.sparseness ?? []);
    return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
  };
  const overall = sparseness(listened);
  const groups = Array.from({ length: groupCount }, (_, g) => {
    const members = listened.filter((_, i) => groupOf[i] === g);
    const others = listened.filter((_, i) => groupOf[i] !== g);
    const tags = distinctiveTags(members.map((id) => tagsOf.get(id)!), others.map((id) => tagsOf.get(id)!));
    // The songs nearest the group's middle, as examples of how it sounds.
    const centre = new Float64Array(EMBEDDING_SIZE);
    for (const id of members) vectorOf.get(id)!.forEach((x, d) => (centre[d] += x));
    const examples = [...members]
      .sort((a, b) => dotWith(centre, vectorOf.get(b)!) - dotWith(centre, vectorOf.get(a)!))
      .slice(0, 3)
      .map((id) => info.get(id)!.name);
    const own = sparseness(members);
    // Mix density is 0 at typical, about ±1 a step; half a step apart is worth saying.
    const mix = own === null || overall === null || Math.abs(own - overall) < 0.5 ? null : own > overall ? ("sparser" as const) : ("denser" as const);
    return {
      // No telling tags (a playlist all tagged alike): name it by its mix if that differs.
      label: tags.length ? tags.join(" · ") : mix ? `${mix} mixes` : `Group ${g + 1}`,
      size: members.length,
      cohesion: playlistCohesion(members.map((id) => vectorOf.get(id)!)),
      examples,
      mix,
    };
  });

  return { id: placeId, name: place.name ?? placeId, excluded: place.excluded === 1, cohesion: playlistCohesion(vectors), groups, songs };
}

/** Turns a playlist on or off as a "Sounds like" candidate. False if there's no such playlist. */
export function setSoundsLikeExcluded(placeId: string, excluded: boolean): boolean {
  if (!sql("SELECT 1 FROM places WHERE id = ? AND kind = 'playlist'").get(placeId)) return false;
  if (excluded) sql("INSERT OR IGNORE INTO sounds_like_excluded (place_id) VALUES (?)").run(placeId);
  else sql("DELETE FROM sounds_like_excluded WHERE place_id = ?").run(placeId);
  return true;
}

/** The song's mix density, if its file in the music folder has been measured. */
export function getMixDensity(trackId: string): MixDensity | null {
  if (!getSetting("MUSIC_FOLDER")) return null;
  const row = sql("SELECT dip_db, gap_share, sub_db, mid_db, flatness FROM track_audio WHERE track_id = ? AND dip_db IS NOT NULL").get(
    trackId
  ) as { dip_db: number; gap_share: number; sub_db: number; mid_db: number; flatness: number } | undefined;
  if (!row) return null;
  return mixDensity({ dipDb: row.dip_db, gapShare: row.gap_share, subDb: row.sub_db, midDb: row.mid_db, flatness: row.flatness });
}
