import { mkdirSync } from "fs";
import path from "path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { profileDataDir } from "@/lib/settings";

/*
 * The library database: library.db in the active profile's data folder
 * (.cache/ for the Default profile unless SGH_DATA_DIR says otherwise — see
 * dataDir.ts and profileDataDir), a SQLite file that can also be
 * opened directly (`sqlite3 .cache/library.db`) to look things up, e.g.
 *
 *   -- every song in a playlist, in order
 *   SELECT position, name, artists FROM place_songs WHERE place_name = 'Doom';
 *   -- a song's genre tags
 *   SELECT genre FROM song_genres WHERE name = 'Stinkfist';
 *   -- which playlists a song is in
 *   SELECT place_name FROM place_songs WHERE name = 'Stinkfist';
 *
 * Genre tags are stored as the AI gave them (normalized, not yet merged
 * into display spellings or given parent genres — see trackGenres.ts).
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tracks (
  uri TEXT PRIMARY KEY,
  -- The bare Spotify ID (uri minus 'spotify:track:'), which genres are keyed by.
  id TEXT GENERATED ALWAYS AS (substr(uri, 15)) STORED,
  name TEXT NOT NULL,
  -- JSON array of artist names
  artists TEXT NOT NULL,
  image TEXT,
  image_large TEXT,
  isrc TEXT,
  duration_ms INTEGER NOT NULL,
  album TEXT,
  release_date TEXT,
  -- 0 when cached before album details were collected
  complete INTEGER NOT NULL,
  -- Title without any version or credit (see baseTitle), for lookups by name.
  base_title TEXT
);
CREATE INDEX IF NOT EXISTS tracks_id ON tracks(id);
CREATE INDEX IF NOT EXISTS tracks_isrc ON tracks(isrc);

-- Playlists and Liked Songs (id 'liked'), as of their last download.
CREATE TABLE IF NOT EXISTS places (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('playlist', 'liked')),
  name TEXT,
  -- Playlists: Spotify's snapshot_id. Liked Songs: its change marker.
  snapshot_id TEXT,
  -- Cache format the songs were downloaded with (see playlistIndex.ts).
  version INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS place_tracks (
  place_id TEXT NOT NULL REFERENCES places(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  track_uri TEXT NOT NULL REFERENCES tracks(uri),
  added_at TEXT NOT NULL,
  PRIMARY KEY (place_id, position)
);
CREATE INDEX IF NOT EXISTS place_tracks_uri ON place_tracks(track_uri);

CREATE TABLE IF NOT EXISTS track_genres (
  track_id TEXT PRIMARY KEY,
  mood_vibe TEXT NOT NULL,
  model TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  -- 1 once the user has changed the tags; the AI then leaves them alone
  -- unless asked to regenerate.
  edited INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS track_genre_tags (
  track_id TEXT NOT NULL REFERENCES track_genres(track_id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  genre TEXT NOT NULL,
  -- How sure the AI is of the tag, 0-100. Null until it's been scored, and
  -- for tags the user added.
  confidence INTEGER,
  -- 1 for a tag the user added; the AI doesn't score these.
  by_user INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (track_id, position)
);
CREATE INDEX IF NOT EXISTS track_genre_tags_genre ON track_genre_tags(genre);

-- Follow-up questions about a song and the AI's answers.
CREATE TABLE IF NOT EXISTS track_chat_messages (
  id INTEGER PRIMARY KEY,
  track_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- JSON {tags: [{genre, confidence}]} when the AI proposed new tags in
  -- this answer, and whether the user applied them.
  suggestion TEXT,
  applied INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS track_chat_messages_track ON track_chat_messages(track_id, id);

-- Flows: playlists (and Liked Songs) wired into one target playlist, which
-- running the flow tops up with their songs (see flows.ts).
CREATE TABLE IF NOT EXISTS flows (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  -- The playlist songs are added to; null until one is picked.
  target_id TEXT,
  created_at INTEGER NOT NULL,
  last_run_at INTEGER,
  last_run_added INTEGER
);

-- One wire per source: which place feeds the flow, and its filters. With
-- no filters set, every song passes.
CREATE TABLE IF NOT EXISTS flow_sources (
  flow_id INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  -- JSON arrays: genre families and exact genres a song must have one of.
  families TEXT NOT NULL DEFAULT '[]',
  genres TEXT NOT NULL DEFAULT '[]',
  -- Minimum average tag confidence (0-100), or null for none.
  min_confidence INTEGER,
  -- Whether songs with no tags pass when filters are set.
  include_untagged INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (flow_id, source_id)
);

-- Jobs besides flows that run on a schedule (see flowSchedule.ts), by
-- name: "library" for updating the saved library.
CREATE TABLE IF NOT EXISTS schedules (
  name TEXT PRIMARY KEY,
  schedule TEXT,
  last_run_at INTEGER
);

-- Songs each flow added to its target, so a run can take out the ones
-- that no longer come through (songs added by hand aren't listed).
CREATE TABLE IF NOT EXISTS flow_added (
  flow_id INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
  track_uri TEXT NOT NULL,
  PRIMARY KEY (flow_id, track_uri)
);

-- One-time imports already done (see once).
CREATE TABLE IF NOT EXISTS done_once (key TEXT PRIMARY KEY);

-- Keys for the /api/v1 API. Only a hash of each key is kept.
-- Managed with scripts/api-token.mjs.
CREATE TABLE IF NOT EXISTS api_tokens (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

-- Prompt lab (dev mode, see lab/store.ts): a test set of songs, the
-- answers expected for them, and runs of a summary prompt over them.
-- Prompts and input data are saved once each, by hash.
CREATE TABLE IF NOT EXISTS lab_prompts (
  hash TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS lab_tracks (
  track_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  -- JSON array of artist names
  artists TEXT NOT NULL,
  -- Why the song is in the set ("174 BPM liquid, not gabber").
  note TEXT NOT NULL DEFAULT '',
  added_at INTEGER NOT NULL
);
-- Every version of a song's expected genres; the newest is current. JSON
-- arrays; an entry may list alternatives as "liquid dnb | liquid funk".
CREATE TABLE IF NOT EXISTS lab_truths (
  id INTEGER PRIMARY KEY,
  track_id TEXT NOT NULL,
  required TEXT NOT NULL,
  acceptable TEXT NOT NULL,
  set_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS lab_truths_track ON lab_truths(track_id, id);
-- What the AI was given for a song (a TrackContext), as of captured_at.
CREATE TABLE IF NOT EXISTS lab_contexts (
  hash TEXT PRIMARY KEY,
  track_id TEXT NOT NULL,
  context TEXT NOT NULL,
  captured_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS lab_contexts_track ON lab_contexts(track_id, captured_at);
CREATE TABLE IF NOT EXISTS lab_runs (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  prompt_hash TEXT NOT NULL REFERENCES lab_prompts(hash),
  -- provider:model
  model TEXT NOT NULL,
  -- 1 when each song was looked up again before the run.
  refreshed INTEGER NOT NULL,
  total INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE TABLE IF NOT EXISTS lab_results (
  run_id INTEGER NOT NULL REFERENCES lab_runs(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL,
  context_hash TEXT,
  -- JSON TrackSummary, or null when the song failed (see error).
  summary TEXT,
  error TEXT,
  PRIMARY KEY (run_id, track_id)
);
-- Small named values; 'live_prompt' is the hash of the summary prompt the
-- app uses in place of the built-in one.
CREATE TABLE IF NOT EXISTS lab_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Audio files in the user's music folder (see localAudio.ts), with the
-- Spotify ID from each one's SPOTIFY_ID tag, or null if it has none.
CREATE TABLE IF NOT EXISTS local_files (
  path TEXT PRIMARY KEY,
  mtime_ms INTEGER NOT NULL,
  track_id TEXT
);
CREATE INDEX IF NOT EXISTS local_files_track ON local_files(track_id);
-- What one file of each song measured (see mixDensity.ts), redone when the
-- file changes. The measures are null when the file couldn't be measured.
CREATE TABLE IF NOT EXISTS track_audio (
  track_id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  mtime_ms INTEGER NOT NULL,
  dip_db REAL,
  gap_share REAL,
  sub_db REAL,
  mid_db REAL,
  flatness REAL,
  measured_at INTEGER NOT NULL
);

-- Playlists the user turned off as "Sounds like" candidates (see
-- getSoundsLike in localAudio.ts). Not tied to places, whose rows are
-- rewritten on every download.
CREATE TABLE IF NOT EXISTS sounds_like_excluded (place_id TEXT PRIMARY KEY);

-- Copies of a playlist's songs' tags, to compare with and restore (see
-- tagSnapshots in trackGenres.ts). tags is JSON: track ID -> TrackGenres.
CREATE TABLE IF NOT EXISTS tag_snapshots (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  playlist_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  tags TEXT NOT NULL
);

-- Artist digging (see artists.ts): saved artists, their releases, and
-- which songs are on each release (the songs themselves go in tracks).
CREATE TABLE IF NOT EXISTS artists (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  image TEXT,
  added_at INTEGER NOT NULL,
  -- When the list of releases was last fetched; null until the first time.
  releases_checked_at INTEGER
);
CREATE TABLE IF NOT EXISTS artist_releases (
  id TEXT PRIMARY KEY,
  artist_id TEXT NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  -- album, single (singles and EPs) or compilation
  album_type TEXT NOT NULL,
  release_date TEXT,
  image TEXT,
  total_tracks INTEGER,
  -- When the release was first opened; null while unseen.
  seen_at INTEGER,
  -- When its songs were fetched; null until then.
  tracks_fetched_at INTEGER
);
CREATE INDEX IF NOT EXISTS artist_releases_artist ON artist_releases(artist_id);
CREATE TABLE IF NOT EXISTS release_tracks (
  release_id TEXT NOT NULL REFERENCES artist_releases(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  track_uri TEXT NOT NULL REFERENCES tracks(uri),
  PRIMARY KEY (release_id, position)
);
CREATE INDEX IF NOT EXISTS release_tracks_uri ON release_tracks(track_uri);
-- Last.fm play counts, looked up once per song. Both null when Last.fm
-- doesn't know the song.
CREATE TABLE IF NOT EXISTS lastfm_plays (
  track_uri TEXT PRIMARY KEY,
  playcount INTEGER,
  listeners INTEGER,
  checked_at INTEGER NOT NULL
);

CREATE VIEW IF NOT EXISTS place_songs AS
SELECT p.id AS place_id, p.name AS place_name, pt.position, pt.added_at,
       t.uri, t.id, t.name,
       (SELECT group_concat(value, ', ') FROM json_each(t.artists)) AS artists,
       t.album, t.release_date, t.duration_ms
FROM place_tracks pt
JOIN places p ON p.id = pt.place_id
JOIN tracks t ON t.uri = pt.track_uri;

CREATE VIEW IF NOT EXISTS song_genres AS
SELECT g.track_id, t.uri, t.name,
       (SELECT group_concat(value, ', ') FROM json_each(t.artists)) AS artists,
       tag.position, tag.genre, g.mood_vibe
FROM track_genres g
JOIN track_genre_tags tag ON tag.track_id = g.track_id
LEFT JOIN tracks t ON t.id = g.track_id;
`;

// Columns added after their table was first created, which CREATE TABLE IF
// NOT EXISTS won't add to an existing database.
const ADDED_COLUMNS: { table: string; column: string; declaration: string }[] = [
  { table: "tracks", column: "base_title", declaration: "TEXT" },
  { table: "track_genres", column: "edited", declaration: "INTEGER NOT NULL DEFAULT 0" },
  { table: "track_genre_tags", column: "confidence", declaration: "INTEGER" },
  { table: "track_genre_tags", column: "by_user", declaration: "INTEGER NOT NULL DEFAULT 0" },
  { table: "track_chat_messages", column: "suggestion", declaration: "TEXT" },
  { table: "track_chat_messages", column: "applied", declaration: "INTEGER NOT NULL DEFAULT 0" },
  // When the song itself first came out (see releaseInfo.ts), which for a
  // remaster is earlier than its album's release_date. Null until looked
  // up; original_release_checked_at says when that was, found or not.
  { table: "tracks", column: "original_release_date", declaration: "TEXT" },
  { table: "tracks", column: "original_release_checked_at", declaration: "INTEGER" },
  // Spotify's album_type for the release this copy is on: album, single
  // (singles and EPs) or compilation. Null until looked up.
  { table: "tracks", column: "album_type", declaration: "TEXT" },
  // The sound model's 1280 numbers for the file (see soundsLike.ts), as
  // float32s. Null until listened to; empty if the file couldn't be.
  { table: "track_audio", column: "embedding", declaration: "BLOB" },
  // Flows: a wire that only lets through songs in no other playlist, and
  // when a flow runs by itself (JSON, see FlowSchedule in flows.ts).
  { table: "flow_sources", column: "only_unsorted", declaration: "INTEGER NOT NULL DEFAULT 0" },
  { table: "flows", column: "schedule", declaration: "TEXT" },
];
// Indexes on added columns, created once the columns exist.
const LATE_INDEXES = "CREATE INDEX IF NOT EXISTS tracks_base_title ON tracks(base_title);";
// Bumped whenever the schema changes, so a dev server's open connection
// picks the change up without a restart.
const SCHEMA_VERSION = 16;

interface DbState {
  path: string;
  db: DatabaseSync;
  statements: Map<string, StatementSync>;
  schemaVersion: number;
}

// On globalThis so dev-server reloads reuse one connection.
const holder = globalThis as typeof globalThis & { __libraryDb?: DbState };

function setUpSchema(db: DatabaseSync) {
  db.exec(SCHEMA);
  for (const { table, column, declaration } of ADDED_COLUMNS) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${declaration}`);
  }
  db.exec(LATE_INDEXES);
}

function state(): DbState {
  const dbPath = path.join(profileDataDir(), "library.db");
  let current = holder.__libraryDb;
  // Another profile's database since the last call: switch to this one's.
  if (current && current.path !== dbPath) {
    current.db.close();
    current = holder.__libraryDb = undefined;
  }
  if (!current) {
    mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    // WAL lets a sqlite3 shell read while the app writes.
    db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    current = holder.__libraryDb = { path: dbPath, db, statements: new Map(), schemaVersion: 0 };
  }
  if (current.schemaVersion !== SCHEMA_VERSION) {
    setUpSchema(current.db);
    current.statements.clear();
    current.schemaVersion = SCHEMA_VERSION;
  }
  return current;
}

/** A prepared statement, reused across calls with the same SQL. */
export function sql(text: string): StatementSync {
  const { db, statements } = state();
  let statement = statements.get(text);
  if (!statement) statements.set(text, (statement = db.prepare(text)));
  return statement;
}

/** Runs `fn` in one transaction: all of its writes land, or none do. */
export function transaction<T>(fn: () => T): T {
  const { db } = state();
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** Runs `fn` (inside a transaction) the first time `key` is seen, never again. */
export function once(key: string, fn: () => void) {
  if (sql("SELECT 1 FROM done_once WHERE key = ?").get(key)) return;
  transaction(() => {
    fn();
    sql("INSERT INTO done_once (key) VALUES (?)").run(key);
  });
}
