"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { SpotifyPlaylist } from "@/lib/spotify/client";
import type { Release, ReleaseSong, SavedArtist } from "@/lib/artists";
import type { StoredTags } from "@/lib/llm/types";
import { LIKED_SONGS_PICKER_ENTRY } from "@/lib/library";
import { PlaylistPicker } from "./PlaylistPicker";
import { GenreChips } from "./GenreTagEditor";
import { usePlayer } from "./PlayerProvider";
import { SongInfoDialog } from "./SongInfoDialog";
import { CloseIcon, PauseIcon, PlayIcon, RefreshIcon } from "./Icons";
import { SpotifyLink } from "./SpotifyLink";

async function send<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json as T;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const trackId = (uri: string) => uri.slice("spotify:track:".length);

const GROUPS = [
  { type: "album", label: "Albums" },
  { type: "single", label: "Singles and EPs" },
  { type: "compilation", label: "Compilations" },
];

function formatDuration(ms: number) {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function formatPlays(n: number) {
  return Intl.NumberFormat(undefined, { notation: "compact" }).format(n);
}

interface SearchResult {
  id: string;
  name: string;
  image: string | null;
}

export function ArtistsView({ tabs }: { tabs: ReactNode }) {
  const { currentUri, isPaused, playTrack, togglePlay } = usePlayer();
  const [artists, setArtists] = useState<SavedArtist[] | null>(null);
  const [lastfm, setLastfm] = useState(true);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [artistId, setArtistId] = useState<string | null>(null);
  const [releases, setReleases] = useState<Release[] | null>(null);
  const [loadingReleases, setLoadingReleases] = useState(false);
  const [releaseId, setReleaseId] = useState<string | null>(null);
  const [songs, setSongs] = useState<ReleaseSong[] | null>(null);
  const [lookingUpPlays, setLookingUpPlays] = useState(false);
  const [genres, setGenres] = useState<Record<string, StoredTags>>({});
  const [tagging, setTagging] = useState<Set<string>>(new Set());
  const [playlists, setPlaylists] = useState<SpotifyPlaylist[]>([]);
  const [destinationId, setDestinationId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The song open in the sorter-style song view.
  const [infoUri, setInfoUri] = useState<string | null>(null);
  // The release on screen, checked when a slow play count lookup finishes.
  const releaseIdRef = useRef<string | null>(null);

  const loadArtists = useCallback(async () => {
    const body = await send<{ artists: SavedArtist[]; lastfm: boolean }>("/api/artists");
    setArtists(body.artists);
    setLastfm(body.lastfm);
  }, []);

  useEffect(() => {
    send<{ artists: SavedArtist[]; lastfm: boolean }>("/api/artists")
      .then((body) => {
        setArtists(body.artists);
        setLastfm(body.lastfm);
      })
      .catch((err) => setError(errorText(err)));
    fetch("/api/playlists")
      .then((res) => res.json())
      .then((body) => setPlaylists(body.playlists ?? []))
      .catch(() => {});
  }, []);

  // An artist added from the sorter (NowPlayingPanel) shows up here too.
  useEffect(() => {
    const reload = () => void loadArtists().catch(() => {});
    window.addEventListener("artists-changed", reload);
    return () => window.removeEventListener("artists-changed", reload);
  }, [loadArtists]);

  // Search as the user types, after a short pause.
  useEffect(() => {
    const q = query.trim();
    if (!q) return;
    const timer = setTimeout(() => {
      send<{ artists: SearchResult[] }>(`/api/artists/search?q=${encodeURIComponent(q)}`)
        .then((body) => setResults(body.artists))
        .catch((err) => setError(errorText(err)));
    }, 350);
    return () => clearTimeout(timer);
  }, [query]);

  // Shows an artist's saved releases; only `refresh` (the Load / New
  // releases buttons) asks Spotify, so browsing the list costs no requests.
  const openArtist = useCallback(
    async (id: string, refresh = false) => {
      setArtistId(id);
      if (!refresh) {
        setReleases(null);
        setReleaseId(null);
        setSongs(null);
      }
      setLoadingReleases(refresh);
      setError(null);
      try {
        const body = await send<{ releases: Release[] }>(`/api/artists/${id}/releases${refresh ? "?refresh=1" : ""}`);
        setReleases(body.releases);
        if (refresh) await loadArtists();
      } catch (err) {
        setError(errorText(err));
        setReleases((prev) => prev ?? []);
      } finally {
        setLoadingReleases(false);
      }
    },
    [loadArtists]
  );

  const showSongs = useCallback(async (list: ReleaseSong[]) => {
    setSongs(list);
    const ids = list.map((s) => trackId(s.uri));
    const body = await send<{ genres: Record<string, StoredTags> }>("/api/track-genres", "POST", { ids }).catch(
      () => null
    );
    if (!body) return;
    setGenres((prev) => {
      // Replaced, not merged: a song whose tags were all removed has no entry.
      const next = { ...prev };
      for (const id of ids) delete next[id];
      return { ...next, ...body.genres };
    });
  }, []);

  const openRelease = async (id: string) => {
    setReleaseId(id);
    releaseIdRef.current = id;
    setSongs(null);
    setError(null);
    try {
      const body = await send<{ songs: ReleaseSong[] }>(`/api/releases/${id}`);
      await showSongs(body.songs);
      // Opening marks it seen; reflect that without refetching.
      setReleases((prev) => prev?.map((r) => (r.id === id ? { ...r, seen: true } : r)) ?? prev);
      loadArtists().catch(() => {});
      // Gem detection runs as soon as a release opens, for songs not yet looked up.
      if (lastfm && body.songs.some((s) => s.lastfm === null)) {
        setLookingUpPlays(true);
        const withPlays = await send<{ songs: ReleaseSong[] }>(`/api/releases/${id}/plays`, "POST");
        if (releaseIdRef.current === id) setSongs(withPlays.songs);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLookingUpPlays(false);
    }
  };

  const addArtist = async (artist: SearchResult) => {
    try {
      const body = await send<{ artists: SavedArtist[] }>("/api/artists", "POST", artist);
      setArtists(body.artists);
      setQuery("");
      void openArtist(artist.id);
    } catch (err) {
      setError(errorText(err));
    }
  };

  const removeArtist = async (id: string) => {
    try {
      const body = await send<{ artists: SavedArtist[] }>(`/api/artists?id=${encodeURIComponent(id)}`, "DELETE");
      setArtists(body.artists);
      if (artistId === id) {
        setArtistId(null);
        setReleases(null);
        setSongs(null);
      }
    } catch (err) {
      setError(errorText(err));
    }
  };

  const tagSong = async (uri: string) => {
    setTagging((prev) => new Set(prev).add(uri));
    try {
      const body = await send<{ summary?: StoredTags; summaryError?: string }>(`/api/track/${trackId(uri)}/summary`);
      if (!body.summary) throw new Error(body.summaryError ?? "No genre info came back.");
      setGenres((prev) => ({ ...prev, [trackId(uri)]: body.summary! }));
      // New tags can make a song a gem.
      if (releaseId) setSongs((await send<{ songs: ReleaseSong[] }>(`/api/releases/${releaseId}`)).songs);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setTagging((prev) => {
        const next = new Set(prev);
        next.delete(uri);
        return next;
      });
    }
  };

  const addSong = async (song: ReleaseSong) => {
    if (!destinationId) return;
    setNotice(null);
    try {
      await send(`/api/playlists/${destinationId}/add`, "POST", { trackUri: song.uri });
      const name = destinationId === LIKED_SONGS_PICKER_ENTRY.id ? "Liked Songs" : playlists.find((p) => p.id === destinationId)?.name;
      setNotice(`Added ${song.name} to ${name ?? "the playlist"}.`);
      setSongs((prev) =>
        prev?.map((s) => (s.uri === song.uri && name && !s.inLibrary.includes(name) ? { ...s, inLibrary: [...s.inLibrary, name] } : s)) ?? prev
      );
    } catch (err) {
      setError(errorText(err));
    }
  };

  const artist = artists?.find((a) => a.id === artistId) ?? null;
  const release = releases?.find((r) => r.id === releaseId) ?? null;
  const destinations = [LIKED_SONGS_PICKER_ENTRY, ...playlists.filter((p) => p.canModify)];
  const gems = songs?.filter((s) => s.gem).length ?? 0;
  const infoIndex = songs?.findIndex((s) => s.uri === infoUri) ?? -1;
  const infoSong = songs?.[infoIndex];

  return (
    <div className="flex h-screen flex-col bg-ground text-ink">
      {infoSong && songs && (
        <SongInfoDialog
          uri={infoSong.uri}
          details={{
            name: infoSong.name,
            artists: infoSong.artists,
            image: release?.image ?? null,
            isrc: null,
            durationMs: infoSong.durationMs,
          }}
          onPrevious={() => infoIndex > 0 && setInfoUri(songs[infoIndex - 1].uri)}
          onNext={() => infoIndex < songs.length - 1 && setInfoUri(songs[infoIndex + 1].uri)}
          canGoPrevious={infoIndex > 0}
          canGoNext={infoIndex < songs.length - 1}
          onClose={() => {
            setInfoUri(null);
            // Tags may have been made or edited in there, which can change gems.
            if (releaseId) {
              send<{ songs: ReleaseSong[] }>(`/api/releases/${releaseId}`)
                .then((body) => showSongs(body.songs))
                .catch(() => {});
            }
          }}
        />
      )}
      <header className="band flex items-center gap-3 px-4 py-2.5">
        {tabs}
        {artists && (
          <span className="text-[13px] text-muted">
            {artists.length === 0 ? "No artists yet" : `${artists.length} artist${artists.length === 1 ? "" : "s"}`}
          </span>
        )}
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[280px_minmax(0,1fr)]">
        <aside className="flex min-h-0 flex-col gap-2.5 overflow-y-auto border-r border-line bg-side p-3.5">
          <h2 className="font-narrow text-base font-bold">Artists</h2>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search Spotify for an artist"
            aria-label="Search for an artist"
            className="rounded-md border border-line bg-ground px-2.5 py-1.5 text-[13px] outline-none placeholder:text-faint focus:border-ink-2"
          />
          {query.trim() && results.length > 0 && (
            <ul className="flex flex-col gap-1 rounded-lg border border-line bg-panel p-1.5">
              {results.map((r) => {
                const saved = artists?.some((a) => a.id === r.id);
                return (
                  <li key={r.id} className="flex items-center gap-2">
                    <Thumb src={r.image} />
                    <span className="min-w-0 flex-1 truncate text-[13px]">{r.name}</span>
                    <SpotifyLink uri={`spotify:artist:${r.id}`} />
                    <button
                      type="button"
                      disabled={saved}
                      onClick={() => void addArtist(r)}
                      className="rounded-md border border-line-strong px-2 py-0.5 text-xs font-semibold hover:bg-raised disabled:opacity-50"
                    >
                      {saved ? "Saved" : "Add"}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {artists?.map((a) => (
            <div
              key={a.id}
              className={`group flex items-center gap-2 rounded-lg border px-2 py-1.5 ${
                a.id === artistId ? "border-line-strong bg-raised" : "border-line hover:bg-panel"
              }`}
            >
              <button type="button" onClick={() => void openArtist(a.id)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                <Thumb src={a.image} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-semibold">{a.name}</span>
                  <span className="block text-xs text-muted">
                    {a.checkedAt === null ? "Releases not loaded" : a.unseen > 0 ? `${a.unseen} of ${a.releases} releases unseen` : `${a.releases} releases, all seen`}
                  </span>
                </span>
              </button>
              <SpotifyLink uri={`spotify:artist:${a.id}`} />
              <button
                type="button"
                onClick={() => void removeArtist(a.id)}
                aria-label={`Remove ${a.name}`}
                title="Remove from your artists"
                className="rounded p-1 text-muted opacity-0 hover:text-ink focus:opacity-100 group-hover:opacity-100"
              >
                <CloseIcon size={14} />
              </button>
            </div>
          ))}
          {artists?.length === 0 && (
            <p className="text-[13px] leading-relaxed text-muted">
              Search for artists above and add them to dig through everything they&apos;ve released.
            </p>
          )}
        </aside>

        <main className="grid min-h-0 min-w-0 grid-cols-[minmax(260px,2fr)_minmax(0,3fr)]">
          <section className="min-h-0 overflow-y-auto border-r border-line p-4">
            {!artist ? (
              <p className="p-4 text-center text-muted">Pick an artist on the left.</p>
            ) : (
              <>
                <div className="mb-4 flex items-center gap-3">
                  {artist.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={artist.image} alt="" className="h-20 w-20 flex-shrink-0 rounded-full object-cover" />
                  ) : (
                    <span className="h-20 w-20 flex-shrink-0 rounded-full bg-raised" />
                  )}
                  <div className="min-w-0 flex-1">
                    <h1 className="font-narrow flex items-center gap-2 text-2xl font-bold">
                      <span className="truncate">{artist.name}</span>
                      <SpotifyLink uri={`spotify:artist:${artist.id}`} />
                    </h1>
                    <p className="text-xs text-muted">
                      {artist.checkedAt === null
                        ? "Releases not loaded yet"
                        : `${artist.releases} releases, ${artist.unseen} unseen · checked ${new Date(artist.checkedAt).toLocaleDateString()}`}
                    </p>
                  </div>
                  {artist.checkedAt !== null && (
                    <button
                      type="button"
                      disabled={loadingReleases}
                      onClick={() => void openArtist(artist.id, true)}
                      title="Ask Spotify for releases added since the last check"
                      className="flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs text-muted hover:bg-raised hover:text-ink disabled:opacity-50"
                    >
                      <RefreshIcon size={14} /> {loadingReleases ? "Checking…" : "New releases"}
                    </button>
                  )}
                </div>
                {artist.checkedAt === null ? (
                  <div className="flex flex-col items-start gap-2 rounded-lg border border-line p-4">
                    <p className="text-[13px] text-muted">
                      Loading asks Spotify for every release, about one request per 10 releases. Each release&apos;s
                      songs are fetched when you open it.
                    </p>
                    <button
                      type="button"
                      disabled={loadingReleases}
                      onClick={() => void openArtist(artist.id, true)}
                      className="rounded-full bg-ink px-4 py-1.5 text-sm font-semibold text-ground hover:bg-ink-2 disabled:opacity-50"
                    >
                      {loadingReleases ? "Loading releases…" : "Load releases"}
                    </button>
                  </div>
                ) : (
                  releases?.length === 0 && <p className="text-[13px] text-muted">No releases found.</p>
                )}
                {GROUPS.map(({ type, label }) => {
                  const group = releases?.filter((r) => r.albumType === type) ?? [];
                  if (group.length === 0) return null;
                  return (
                    <div key={type} className="mb-4">
                      <h2 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
                        {label} ({group.length})
                      </h2>
                      <ul className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-3">
                        {group.map((r) => (
                          <li key={r.id}>
                            <button
                              type="button"
                              onClick={() => void openRelease(r.id)}
                              className={`flex w-full flex-col gap-1 rounded-md p-1.5 text-left ${
                                r.id === releaseId ? "bg-raised ring-1 ring-line-strong" : "hover:bg-panel"
                              }`}
                            >
                              <span className="relative block aspect-square w-full overflow-hidden rounded bg-raised">
                                {r.image && (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img
                                    src={r.image}
                                    alt=""
                                    loading="lazy"
                                    className="h-full w-full object-cover"
                                  />
                                )}
                              </span>
                              {/* "new" and "seen" go on the title: the guidelines forbid dimming or covering cover art. */}
                              <span className="flex min-w-0 items-center gap-1.5">
                                {!r.seen && (
                                  <span className="flex-shrink-0 rounded-full bg-ink px-1.5 text-[10px] font-semibold text-ground">
                                    new
                                  </span>
                                )}
                                <span className={`truncate text-[13px] font-medium ${r.seen ? "text-muted" : ""}`}>{r.name}</span>
                              </span>
                              <span className="block text-xs text-muted">
                                {r.releaseDate?.slice(0, 4) ?? "—"}
                                {r.totalTracks ? ` · ${r.totalTracks} song${r.totalTracks === 1 ? "" : "s"}` : ""}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </>
            )}
          </section>

          <section className="min-h-0 overflow-y-auto p-4">
            {error && (
              <p role="alert" className="mb-3 rounded-md border border-line px-3 py-2 text-[13px] text-danger">
                {error}
              </p>
            )}
            {notice && <p className="mb-3 text-[13px] text-muted">{notice}</p>}
            {!release ? (
              artist && <p className="p-4 text-center text-muted">Open a release to see its songs.</p>
            ) : (
              <>
                <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                  {release.image && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={release.image} alt="" className="h-24 w-24 flex-shrink-0 rounded object-cover" />
                  )}
                  <div className="min-w-0">
                    <h2 className="font-narrow flex items-center gap-2 text-xl font-bold">
                      {release.name}
                      <SpotifyLink uri={`spotify:album:${release.id}`} />
                    </h2>
                    <p className="text-xs text-muted">
                      {release.releaseDate ?? ""}
                      {lookingUpPlays
                        ? " · Looking up play counts on Last.fm…"
                        : !lastfm
                          ? " · Add a Last.fm API key in Settings to find hidden gems"
                          : gems > 0
                            ? ` · ${gems} hidden gem${gems === 1 ? "" : "s"}`
                            : ""}
                    </p>
                  </div>
                  </div>
                  <div className="w-56">
                    <PlaylistPicker
                      playlists={destinations}
                      selectedId={destinationId}
                      onSelect={setDestinationId}
                      placeholder="Playlist to add songs to…"
                    />
                  </div>
                </div>
                {songs === null ? (
                  <p className="text-[13px] text-muted">Loading songs…</p>
                ) : (
                  <ol className="flex flex-col">
                    {songs.map((song, i) => {
                      const playing = currentUri === song.uri;
                      const tags = genres[trackId(song.uri)];
                      return (
                        <li key={song.uri} className="flex items-start gap-2 border-b border-line py-2">
                          <span className="w-5 pt-0.5 text-right text-xs text-faint">{i + 1}</span>
                          <button
                            type="button"
                            onClick={() => void (playing ? togglePlay() : playTrack(song.uri))}
                            aria-label={playing && !isPaused ? `Pause ${song.name}` : `Play ${song.name}`}
                            className="rounded p-0.5 text-muted hover:text-ink"
                          >
                            {playing && !isPaused ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
                          </button>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-baseline gap-2">
                              <button
                                type="button"
                                onClick={() => setInfoUri(song.uri)}
                                title="Open the song view: genres, tags, chat and its data"
                                className="truncate text-left text-[14px] font-medium underline-offset-2 hover:underline"
                              >
                                {song.name}
                              </button>
                              {song.gem && (
                                <span
                                  className="rounded-full border border-line-strong px-1.5 text-[11px] font-semibold"
                                  title="Few plays next to this artist's other songs, in subgenres you like"
                                >
                                  ◆ hidden gem
                                </span>
                              )}
                            </div>
                            <div className="truncate text-xs text-muted">
                              {song.artists.join(", ")} · {formatDuration(song.durationMs)}
                              {song.lastfm?.playcount != null && (
                                <span title={`${song.lastfm.listeners?.toLocaleString() ?? "?"} listeners on Last.fm`}>
                                  {" "}· {formatPlays(song.lastfm.playcount)} plays{song.lowPlays && !song.gem ? " (few)" : ""}
                                </span>
                              )}
                              {song.lastfm && song.lastfm.playcount === null && " · not on Last.fm"}
                              {song.alsoOn.length > 0 && ` · also on ${song.alsoOn.join(", ")}`}
                            </div>
                            {song.inLibrary.length > 0 && (
                              <div className="mt-0.5 truncate text-xs text-ok" title={song.inLibrary.join(", ")}>
                                In {song.inLibrary.join(", ")}
                              </div>
                            )}
                            <div className="mt-1">
                              {tags && tags.own.length > 0 ? (
                                <GenreChips genres={tags} size="sm" />
                              ) : (
                                <button
                                  type="button"
                                  disabled={tagging.has(song.uri)}
                                  onClick={() => void tagSong(song.uri)}
                                  className="text-xs text-muted underline-offset-2 hover:text-ink hover:underline disabled:opacity-60"
                                >
                                  {tagging.has(song.uri) ? "Tagging…" : "Tag genres"}
                                </button>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setInfoUri(song.uri)}
                            title="Genres, tags, chat and the song's data, as in the sorter"
                            className="rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:bg-raised hover:text-ink"
                          >
                            Song view
                          </button>
                          <button
                            type="button"
                            disabled={!destinationId}
                            onClick={() => void addSong(song)}
                            title={destinationId ? "Add to the chosen playlist" : "Choose a playlist first"}
                            className="rounded-md border border-line-strong px-2 py-0.5 text-xs font-semibold hover:bg-raised disabled:opacity-40"
                          >
                            Add
                          </button>
                          <SpotifyLink uri={song.uri} />
                        </li>
                      );
                    })}
                  </ol>
                )}
              </>
            )}
          </section>
        </main>
      </div>
    </div>
  );
}

function Thumb({ src }: { src: string | null }) {
  // eslint-disable-next-line @next/next/no-img-element
  return src ? <img src={src} alt="" className="h-8 w-8 flex-shrink-0 rounded object-cover" /> : <span className="h-8 w-8 flex-shrink-0 rounded bg-raised" />;
}
