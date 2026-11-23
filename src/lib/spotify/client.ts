import { fetchWithTimeout } from "@/lib/fetchWithTimeout";
import { getCache } from "@/lib/cache";
import { ALBUM_ID_PREFIX } from "@/lib/library";

const API_BASE = "https://api.spotify.com/v1";

export interface SpotifyImage {
  url: string;
  width: number | null;
  height: number | null;
}

export interface SpotifyPlaylist {
  id: string;
  name: string;
  images: SpotifyImage[];
  // Spotify's Feb 2026 migration renamed the playlist object's track-count
  // field from "tracks" to "items"; we normalize back to "tracks" at the
  // client boundary (see getUserPlaylists) so the rest of the app doesn't
  // have to know about that rename. Still optional: Spotify omits it for
  // some playlists (e.g. ones you can only partially see) even when the
  // playlist entry itself is otherwise present.
  tracks?: { total: number };
  owner: { id: string; display_name: string | null };
  collaborative: boolean;
  // Not a raw Spotify field — computed in getUserPlaylists() from
  // owner.id/collaborative vs. the current user, so callers don't each
  // have to know the "own or collaborate" rule for which playlists accept
  // track adds (see getPlaylistLibraryTracks's note on the same restriction).
  canModify: boolean;
  // Changes whenever the playlist's contents change.
  snapshot_id?: string;
}

export interface SpotifyArtist {
  id: string;
  name: string;
  genres?: string[];
}

export interface SpotifyTrack {
  id: string;
  uri: string;
  name: string;
  artists: SpotifyArtist[];
  album: { id: string; name: string; images: SpotifyImage[]; release_date: string };
  duration_ms: number;
  // Removed from the Track object entirely by Spotify's Feb 2026 migration —
  // kept optional so a leftover request for it just quietly comes back empty
  // rather than lying about always being present.
  popularity?: number;
  explicit: boolean;
}

export interface SpotifyRelease {
  id: string;
  name: string;
  album_type: string;
  release_date: string;
  images: SpotifyImage[];
  total_tracks: number;
}

export interface SpotifyPlaylistTrackItem {
  added_at: string;
  track: SpotifyTrack | null;
}

// One entry of a playlist or Liked Songs: everything the app keeps about a
// track, so that once any request has seen it (a library scan, a playlist
// opened in the sorter, a genre lookup) nothing needs to ask Spotify again.
export interface LibraryTrack {
  uri: string;
  name: string;
  artists: string[];
  // Smallest album image, for a thumbnail.
  image: string | null;
  // Recording code: a single and its album re-release usually share it.
  isrc: string | null;
  durationMs: number;
  addedAt: string;
  // Missing (undefined) on entries cached before these were collected;
  // isCompleteTrack() tells the two apart.
  album?: string | null;
  releaseDate?: string | null;
  // Largest album image, for the now-playing view.
  imageLarge?: string | null;
}

export function isCompleteTrack(track: LibraryTrack): boolean {
  return track.album !== undefined;
}

interface RawLibraryTrack {
  uri: string;
  name: string;
  duration_ms?: number;
  external_ids?: { isrc?: string };
  artists: { name: string }[];
  album?: { name?: string; release_date?: string; images?: SpotifyImage[] };
}

export function toLibraryTrack(raw: RawLibraryTrack, addedAt: string): LibraryTrack {
  const images = raw.album?.images ?? [];
  return {
    uri: raw.uri,
    name: raw.name,
    artists: raw.artists.map((a) => a.name),
    image: images[images.length - 1]?.url ?? null,
    isrc: raw.external_ids?.isrc?.toUpperCase() ?? null,
    durationMs: raw.duration_ms ?? 0,
    addedAt,
    album: raw.album?.name ?? null,
    releaseDate: raw.album?.release_date ?? null,
    imageLarge: images[0]?.url ?? null,
  };
}

/** A cached track in the shape the subgenre sorter's playlist views use. */
export function toPlaylistTrackItem(track: LibraryTrack): SpotifyPlaylistTrackItem {
  const images = [...new Set([track.imageLarge, track.image].filter((url): url is string => Boolean(url)))];
  return {
    added_at: track.addedAt,
    track: {
      id: track.uri.startsWith("spotify:track:") ? track.uri.slice("spotify:track:".length) : track.uri,
      uri: track.uri,
      name: track.name,
      // Artist and album IDs aren't cached; nothing in the views uses them.
      artists: track.artists.map((name) => ({ id: "", name })),
      album: {
        id: "",
        name: track.album ?? "",
        images: images.map((url) => ({ url, width: null, height: null })),
        release_date: track.releaseDate ?? "",
      },
      duration_ms: track.durationMs,
      explicit: false,
    },
  };
}

// Spotify's Feb 2026 migration renamed /playlists/{id}/tracks to
// /playlists/{id}/items and, within it, the playlist's "tracks" count to
// "items" (and each entry's "track" field to "item"). getUserPlaylists()
// and getPlaylistLibraryTracks() normalize back to our stable shapes so the
// rest of the app is insulated from that rename.
interface RawSpotifyPlaylist extends Omit<SpotifyPlaylist, "tracks" | "canModify"> {
  items?: { total: number };
}

export class SpotifyApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = "SpotifyApiError";
  }
}

const TRANSIENT_STATUS_CODES = new Set([429, 500, 502, 503, 504]);
// Spotify can answer a 429 with a Retry-After of minutes or hours. Waiting
// that out silently looks like a hang, so longer waits fail instead.
const MAX_RETRY_WAIT_MS = 30_000;

// Process-wide Spotify bookkeeping, on globalThis so every route shares it:
// when Spotify has blocked the app (a long Retry-After), and how many
// requests went out today, logged so it's visible what spends the budget.
interface SpotifyUsage {
  blockedUntil: number | null;
  day: string;
  requests: number;
}
const usageHolder = globalThis as typeof globalThis & { __spotifyUsage?: SpotifyUsage };
usageHolder.__spotifyUsage ??= { blockedUntil: null, day: "", requests: 0 };
const usage = usageHolder.__spotifyUsage;

// The block is also saved to disk so a server restart doesn't forget it and
// send more requests into a block Spotify is still enforcing.
const blockCache = getCache<number>("spotify-block");
let blockLoaded = false;

async function currentBlock(): Promise<number | null> {
  if (!blockLoaded) {
    blockLoaded = true;
    usage.blockedUntil = (await blockCache.get("blockedUntil")) ?? usage.blockedUntil;
  }
  return usage.blockedUntil && usage.blockedUntil > Date.now() ? usage.blockedUntil : null;
}

async function recordBlock(waitMs: number) {
  usage.blockedUntil = Date.now() + waitMs;
  await blockCache.set("blockedUntil", usage.blockedUntil, waitMs);
}

/** Forgets the block held in memory, which was on the Spotify app of the profile switched away from. */
export function resetSpotifyBlock() {
  usage.blockedUntil = null;
  blockLoaded = false;
}

/** When Spotify's block on this app ends, or null if it isn't blocked. */
export function getSpotifyBlockedUntil(): Promise<number | null> {
  return currentBlock();
}

function countRequest(path: string) {
  const today = new Date().toDateString();
  if (usage.day !== today) {
    usage.day = today;
    usage.requests = 0;
  }
  usage.requests++;
  if (usage.requests % 50 === 0) {
    console.info(`[spotify] ${usage.requests} requests today (latest: ${path.split("?")[0]})`);
  }
}

function blockedMessage(until: number): string {
  const when = new Date(until).toLocaleString(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  return `Spotify has blocked this app's requests for ${formatWait(until - Date.now())} (until ${when}). Nothing is sent to Spotify until then.`;
}

function formatWait(ms: number): string {
  const minutes = Math.ceil(ms / 60_000);
  if (ms < 60_000) return `${Math.ceil(ms / 1000)} seconds`;
  if (minutes < 120) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  return `${Math.round(minutes / 60)} hours`;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class SpotifyClient {
  // Called before sleeping out a rate limit, so long-running callers can
  // show that they're waiting rather than stuck.
  onRateLimitWait?: (waitMs: number) => void;

  constructor(private accessToken: string) {}

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    // Spotify's per-app rate limit (and the occasional 5xx) is easy to hit
    // once a track summary fires off several requests at once (track +
    // per-artist fetches) — retry transient failures a few times, honoring
    // Retry-After on a 429 rather than guessing at a backoff. A short
    // per-attempt timeout (Spotify is normally sub-second) keeps the worst
    // case bounded — a track summary chains this behind an LLM call too,
    // and the client that's waiting on the whole thing has its own ceiling.
    const MAX_ATTEMPTS = 3;
    const TIMEOUT_MS = 8_000;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const isLastAttempt = attempt === MAX_ATTEMPTS;
      // Asking again during a block only earns another 429 (and may count
      // against the app), so fail locally instead.
      const blockedUntil = await currentBlock();
      if (blockedUntil) throw new SpotifyApiError(429, blockedMessage(blockedUntil));
      countRequest(path);
      let res: Response;
      try {
        res = await fetchWithTimeout(
          `${API_BASE}${path}`,
          {
            ...init,
            headers: {
              Authorization: `Bearer ${this.accessToken}`,
              "Content-Type": "application/json",
              ...init?.headers,
            },
          },
          TIMEOUT_MS
        );
      } catch (err) {
        // Network error or our own timeout — treat the same as a transient
        // HTTP failure rather than letting a single stalled request kill
        // the whole call outright.
        if (isLastAttempt) throw err;
        await sleep(500 * attempt);
        continue;
      }

      if (res.ok) return this.parseResponse<T>(res);

      const retryAfterHeader = res.headers.get("Retry-After");
      const retryAfterMs = retryAfterHeader ? Number(retryAfterHeader) * 1000 : NaN;
      if (res.status === 429 && retryAfterMs > MAX_RETRY_WAIT_MS) {
        console.warn(`Spotify rate limit on ${path}: blocked for ${formatWait(retryAfterMs)}`);
        await recordBlock(retryAfterMs);
        throw new SpotifyApiError(429, blockedMessage(Date.now() + retryAfterMs));
      }

      if (TRANSIENT_STATUS_CODES.has(res.status) && !isLastAttempt) {
        const waitMs = Number.isFinite(retryAfterMs) ? retryAfterMs : 500 * attempt;
        if (res.status === 429) {
          console.warn(`Spotify rate limit on ${path}: waiting ${formatWait(waitMs)}`);
          this.onRateLimitWait?.(waitMs);
        }
        await sleep(waitMs);
        continue;
      }

      const body = await res.text();
      throw new SpotifyApiError(res.status, `Spotify API ${path} failed: ${res.status} ${body}`);
    }
    throw new Error("unreachable");
  }

  private async parseResponse<T>(res: Response): Promise<T> {
    if (res.status === 204) return undefined as T;
    // Some writes (PUT /me/library) answer 200 with an empty body.
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  getCurrentUser() {
    return this.request<{ id: string; display_name: string | null }>("/me");
  }

  async getUserPlaylists(): Promise<SpotifyPlaylist[]> {
    const [currentUser, rawPlaylists] = await Promise.all([
      this.getCurrentUser(),
      (async () => {
        const raw: RawSpotifyPlaylist[] = [];
        let url: string | null = "/me/playlists?limit=50";
        while (url) {
          const page: { items: (RawSpotifyPlaylist | null)[]; next: string | null } =
            await this.request(url);
          // /me/playlists can include null entries for playlists that became
          // inaccessible (deleted, region-locked, etc.) — drop those.
          raw.push(...page.items.filter((item): item is RawSpotifyPlaylist => item !== null));
          url = page.next ? page.next.replace(API_BASE, "") : null;
        }
        return raw;
      })(),
    ]);

    return rawPlaylists.map((raw) => {
      const { items, ...rest } = raw;
      return {
        ...rest,
        tracks: items,
        canModify: raw.owner.id === currentUser.id || raw.collaborative,
      };
    });
  }

  // NOTE: as of Spotify's Feb 2026 API migration, this only returns track
  // data for playlists the authenticated user owns or collaborates on —
  // playlists you just follow (including other users' or Spotify's own)
  // now 403 here even though they still show up in getUserPlaylists().
  async getPlaylistLibraryTracks(playlistId: string): Promise<LibraryTrack[]> {
    const tracks: LibraryTrack[] = [];
    let url: string | null =
      `/playlists/${playlistId}/items?limit=100&fields=` +
      encodeURIComponent(
        "next,items(added_at,item(uri,name,duration_ms,external_ids(isrc),artists(name),album(name,release_date,images)))"
      );
    while (url) {
      const page: { items: { added_at: string; item: RawLibraryTrack | null }[]; next: string | null } =
        await this.request(url);
      for (const raw of page.items) if (raw.item?.uri) tracks.push(toLibraryTrack(raw.item, raw.added_at));
      url = page.next ? page.next.replace(API_BASE, "") : null;
    }
    return tracks;
  }

  // Liked Songs entries use "track" for the item; accept "item" too in case
  // the Feb 2026 "track" -> "item" rename reaches this endpoint.
  async getLikedTracks(onPage?: (fetched: number, total: number) => void): Promise<LibraryTrack[]> {
    type Page = {
      items: { added_at: string; track?: RawLibraryTrack | null; item?: RawLibraryTrack | null }[];
      next: string | null;
      total: number;
    };
    const tracks: LibraryTrack[] = [];
    let url: string | null = "/me/tracks?limit=50";
    while (url) {
      const page: Page = await this.request(url);
      for (const raw of page.items) {
        const track = raw.track ?? raw.item;
        if (track?.uri) tracks.push(toLibraryTrack(track, raw.added_at));
      }
      onPage?.(tracks.length, page.total);
      url = page.next ? page.next.replace(API_BASE, "") : null;
    }
    return tracks;
  }

  // Liked Songs has no snapshot_id; its size plus its newest entry changes
  // whenever a track is liked or unliked, which is close enough to tell
  // when a cached copy is stale.
  async getLikedTracksMarker(): Promise<string> {
    const page = await this.request<{
      total: number;
      items: { added_at: string; track?: { uri: string } | null; item?: { uri: string } | null }[];
    }>("/me/tracks?limit=1");
    const newest = page.items[0];
    return `${page.total}:${newest?.added_at ?? ""}:${(newest?.track ?? newest?.item)?.uri ?? ""}`;
  }

  // Saved albums, shaped as read-only playlists so they can sit in a
  // PlaylistPicker. Needs user-library-read.
  async getSavedAlbums(): Promise<SpotifyPlaylist[]> {
    type Page = {
      items: {
        album: { id: string; name: string; images: SpotifyImage[]; artists: { name: string }[]; total_tracks: number };
      }[];
      next: string | null;
    };
    const albums: SpotifyPlaylist[] = [];
    let url: string | null = "/me/albums?limit=50";
    while (url) {
      const page: Page = await this.request(url);
      for (const { album } of page.items) {
        albums.push({
          id: `${ALBUM_ID_PREFIX}${album.id}`,
          name: `${album.name} – ${album.artists.map((a) => a.name).join(", ")}`,
          images: album.images,
          tracks: { total: album.total_tracks },
          owner: { id: "", display_name: null },
          collaborative: false,
          canModify: false,
        });
      }
      url = page.next ? page.next.replace(API_BASE, "") : null;
    }
    return albums;
  }

  // Album tracks come without album details, so those are added from the album.
  async getAlbumLibraryTracks(albumId: string): Promise<LibraryTrack[]> {
    type TrackPage = { items: RawLibraryTrack[]; next: string | null };
    const album = await this.request<{
      name: string;
      release_date: string;
      images: SpotifyImage[];
      tracks: TrackPage;
    }>(`/albums/${albumId}`);
    const albumInfo = { name: album.name, release_date: album.release_date, images: album.images };
    const tracks: LibraryTrack[] = [];
    let page: TrackPage | null = album.tracks;
    while (page) {
      for (const raw of page.items) if (raw.uri) tracks.push(toLibraryTrack({ ...raw, album: albumInfo }, ""));
      page = page.next ? await this.request<TrackPage>(page.next.replace(API_BASE, "")) : null;
    }
    return tracks;
  }

  async searchArtists(query: string): Promise<{ id: string; name: string; images: SpotifyImage[] }[]> {
    const body = await this.request<{ artists: { items: { id: string; name: string; images: SpotifyImage[] }[] } }>(
      `/search?type=artist&limit=10&q=${encodeURIComponent(query)}`
    );
    return body.artists.items;
  }

  /**
   * The artist credited on a song by this name, with their photos; null if
   * none is. One request when the artist's id is known, two when not.
   */
  async findTrackArtist(
    trackId: string,
    name: string,
    knownId?: string
  ): Promise<{ id: string; name: string; images: SpotifyImage[] } | null> {
    if (knownId) return this.request(`/artists/${knownId}`);
    const track = await this.request<{ artists: { id: string; name: string }[] }>(`/tracks/${trackId}`);
    const credited = track.artists.find((a) => a.name.toLowerCase() === name.toLowerCase());
    return credited ? this.request(`/artists/${credited.id}`) : null;
  }

  /** An artist's own releases (not ones they only appear on), as Spotify lists them. Pages of 10: Spotify answers "Invalid limit" to more. */
  async getArtistReleases(artistId: string): Promise<SpotifyRelease[]> {
    const releases: SpotifyRelease[] = [];
    let url: string | null = `/artists/${artistId}/albums?include_groups=album,single,compilation&limit=10`;
    while (url) {
      const page: { items: (SpotifyRelease | null)[]; next: string | null } = await this.request(url);
      releases.push(...page.items.filter((item): item is SpotifyRelease => item !== null));
      url = page.next ? page.next.replace(API_BASE, "") : null;
    }
    return releases;
  }

  /** The best match's id for a song, or null. Prefers a result credited to `artist`. */
  async findTrackId(artist: string, title: string): Promise<string | null> {
    const q = encodeURIComponent(`track:${title} artist:${artist}`);
    const body = await this.request<{ tracks: { items: { id: string; artists: { name: string }[] }[] } }>(
      `/search?type=track&limit=5&q=${q}`
    );
    const items = body.tracks.items;
    const credited = items.find((t) => t.artists.some((a) => a.name.toLowerCase() === artist.toLowerCase()));
    return (credited ?? items[0])?.id ?? null;
  }

  async getTrackDetails(trackId: string): Promise<LibraryTrack> {
    return toLibraryTrack(await this.request<RawLibraryTrack>(`/tracks/${trackId}`), "");
  }

  /** The kind of release a track's copy is on: album, single (or EP), or compilation. */
  async getAlbumType(trackId: string): Promise<string | null> {
    const raw = await this.request<{ album?: { album_type?: string } }>(`/tracks/${trackId}`);
    return raw.album?.album_type ?? null;
  }

  // One small request that says whether a cached copy of a playlist is
  // still current, instead of downloading the whole playlist to find out.
  async getPlaylistSnapshot(playlistId: string): Promise<string | null> {
    const body = await this.request<{ snapshot_id?: string }>(`/playlists/${playlistId}?fields=snapshot_id`);
    return body.snapshot_id ?? null;
  }

  async createPlaylist(options: {
    name: string;
    description: string;
    isPublic: boolean;
    collaborative: boolean;
  }): Promise<SpotifyPlaylist> {
    const raw = await this.request<RawSpotifyPlaylist>("/me/playlists", {
      method: "POST",
      body: JSON.stringify({
        name: options.name,
        description: options.description,
        // Spotify rejects collaborative playlists that are also public.
        public: options.collaborative ? false : options.isPublic,
        collaborative: options.collaborative,
      }),
    });
    const { items, ...rest } = raw;
    return { ...rest, images: rest.images ?? [], tracks: items ?? { total: 0 }, canModify: true };
  }

  // Adds and removes return the playlist's new snapshot_id, which lets the
  // cached copy be updated in place rather than downloaded again.

  addTrackToPlaylist(playlistId: string, trackUri: string): Promise<string | null> {
    return this.addTracksToPlaylist(playlistId, [trackUri]);
  }

  async addTracksToPlaylist(playlistId: string, trackUris: string[]): Promise<string | null> {
    let snapshotId: string | null = null;
    // Spotify takes at most 100 URIs per request.
    for (let i = 0; i < trackUris.length; i += 100) {
      const body = await this.request<{ snapshot_id?: string }>(`/playlists/${playlistId}/items`, {
        method: "POST",
        body: JSON.stringify({ uris: trackUris.slice(i, i + 100) }),
      });
      snapshotId = body?.snapshot_id ?? null;
    }
    return snapshotId;
  }

  /** Inserts songs at a position in a playlist (0 is the top). */
  async addTracksToPlaylistAt(playlistId: string, trackUris: string[], position: number): Promise<string | null> {
    const body = await this.request<{ snapshot_id?: string }>(`/playlists/${playlistId}/items`, {
      method: "POST",
      body: JSON.stringify({ uris: trackUris, position }),
    });
    return body?.snapshot_id ?? null;
  }

  // Unlikes songs (takes them out of Liked Songs). Needs user-library-modify.
  async removeFromLibrary(trackUris: string[]): Promise<void> {
    for (let i = 0; i < trackUris.length; i += 40) {
      const uris = trackUris.slice(i, i + 40).join(",");
      await this.request(`/me/library?uris=${encodeURIComponent(uris)}`, { method: "DELETE" });
    }
  }

  // Likes songs (adds them to Liked Songs). Needs user-library-modify.
  async saveToLibrary(trackUris: string[]): Promise<void> {
    // Spotify takes at most 40 URIs per request.
    for (let i = 0; i < trackUris.length; i += 40) {
      const uris = trackUris.slice(i, i + 40).join(",");
      await this.request(`/me/library?uris=${encodeURIComponent(uris)}`, { method: "PUT" });
    }
  }

  removeTrackFromPlaylist(playlistId: string, trackUri: string): Promise<string | null> {
    return this.removeTracksFromPlaylist(playlistId, [trackUri]);
  }

  async removeTracksFromPlaylist(playlistId: string, trackUris: string[]): Promise<string | null> {
    let snapshotId: string | null = null;
    // Spotify takes at most 100 items per request.
    for (let i = 0; i < trackUris.length; i += 100) {
      const body = await this.request<{ snapshot_id?: string }>(`/playlists/${playlistId}/items`, {
        method: "DELETE",
        body: JSON.stringify({ items: trackUris.slice(i, i + 100).map((uri) => ({ uri })) }),
      });
      snapshotId = body?.snapshot_id ?? null;
    }
    return snapshotId;
  }
}
