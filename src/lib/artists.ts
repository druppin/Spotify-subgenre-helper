import { sql, transaction } from "@/lib/db";
import { getTrack, saveTrack } from "@/lib/libraryStore";
import { isCompleteTrack, type SpotifyClient, type SpotifyImage } from "@/lib/spotify/client";
import { foldText, normalizeTitle } from "@/lib/songIdentity";
import { getTrackPlays } from "@/lib/lastfm";
import { LIKED_SONGS_ID } from "@/lib/library";
import { isGem, isLowPlays } from "@/lib/gems";

/*
 * Artist digging: a saved list of artists, each one's releases, and the
 * songs on them with Last.fm play counts to spot hidden gems. Spotify is
 * only asked when the user says so: an artist's releases when they press
 * Load (or check for new ones), a release's songs when it's opened. Adding
 * an artist costs nothing.
 */

export interface SavedArtist {
  id: string;
  name: string;
  image: string | null;
  releases: number;
  unseen: number;
  // When the releases were last loaded from Spotify; null if never.
  checkedAt: number | null;
}

export interface Release {
  id: string;
  name: string;
  albumType: string;
  releaseDate: string | null;
  image: string | null;
  totalTracks: number | null;
  seen: boolean;
}

export interface ReleaseSong {
  uri: string;
  name: string;
  artists: string[];
  durationMs: number;
  // Playlists (and Liked Songs) holding this song or another release of it.
  inLibrary: string[];
  // This artist's other releases with the same song.
  alsoOn: string[];
  // null until looked up; plays and listeners are null when Last.fm doesn't know it.
  lastfm: { playcount: number | null; listeners: number | null } | null;
  lowPlays: boolean;
  gem: boolean;
}

const image = (images: SpotifyImage[]) => images[0]?.url ?? null;

export function listArtists(): SavedArtist[] {
  return sql(
    `SELECT a.id, a.name, a.image, a.releases_checked_at AS checkedAt,
            (SELECT count(*) FROM artist_releases r WHERE r.artist_id = a.id) AS releases,
            (SELECT count(*) FROM artist_releases r WHERE r.artist_id = a.id AND r.seen_at IS NULL) AS unseen
     FROM artists a ORDER BY a.name COLLATE NOCASE`
  ).all() as unknown as SavedArtist[];
}

export function addArtist(artist: { id: string; name: string; image: string | null }) {
  sql("INSERT INTO artists (id, name, image, added_at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING").run(
    artist.id,
    artist.name,
    artist.image,
    Date.now()
  );
}

/** Forgets an artist and their releases (play counts stay, they're per song). */
export function removeArtist(id: string) {
  sql("DELETE FROM artists WHERE id = ?").run(id);
}

/** An artist's saved releases, newest first; with `spotify`, fetched from Spotify first. */
export async function getReleases(spotify: SpotifyClient | null, artistId: string): Promise<Release[]> {
  if (spotify) {
    const releases = await spotify.getArtistReleases(artistId);
    const upsert = sql(
      `INSERT INTO artist_releases (id, artist_id, name, album_type, release_date, image, total_tracks)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, album_type = excluded.album_type,
         release_date = excluded.release_date, image = excluded.image, total_tracks = excluded.total_tracks`
    );
    transaction(() => {
      for (const r of releases) {
        upsert.run(r.id, artistId, r.name, r.album_type, r.release_date ?? null, image(r.images), r.total_tracks ?? null);
      }
      sql("UPDATE artists SET releases_checked_at = ? WHERE id = ?").run(Date.now(), artistId);
    });
  }
  const rows = sql(
    `SELECT id, name, album_type, release_date, image, total_tracks, seen_at FROM artist_releases
     WHERE artist_id = ? ORDER BY release_date DESC, name`
  ).all(artistId) as {
    id: string;
    name: string;
    album_type: string;
    release_date: string | null;
    image: string | null;
    total_tracks: number | null;
    seen_at: number | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    albumType: r.album_type,
    releaseDate: r.release_date,
    image: r.image,
    totalTracks: r.total_tracks,
    seen: r.seen_at !== null,
  }));
}

function releaseRow(releaseId: string) {
  const row = sql(
    `SELECT r.artist_id, r.tracks_fetched_at, a.name AS artist_name FROM artist_releases r
     JOIN artists a ON a.id = r.artist_id WHERE r.id = ?`
  ).get(releaseId) as { artist_id: string; tracks_fetched_at: number | null; artist_name: string } | undefined;
  if (!row) throw new Error("That release isn't saved; open its artist first.");
  return row;
}

function releaseTrackUris(releaseId: string): string[] {
  return (
    sql("SELECT track_uri FROM release_tracks WHERE release_id = ? ORDER BY position").all(releaseId) as {
      track_uri: string;
    }[]
  ).map((r) => r.track_uri);
}

// Same song across releases: same ISRC, else same title without version tags.
const songKey = (t: { isrc: string | null; name: string }) => t.isrc ?? `title:${normalizeTitle(t.name)}`;

/** Where in the library a song (any release of it by the same artists) already is. */
function libraryPlaces(track: { uri: string; isrc: string | null; name: string; artists: string[] }): string[] {
  const rows = sql(
    `SELECT DISTINCT t.uri, t.isrc, t.name, t.artists, p.id AS place_id, p.name AS place_name
     FROM tracks t JOIN place_tracks pt ON pt.track_uri = t.uri JOIN places p ON p.id = pt.place_id
     WHERE t.uri = ? OR t.isrc = ? OR t.base_title = (SELECT base_title FROM tracks WHERE uri = ?)`
  ).all(track.uri, track.isrc, track.uri) as {
    uri: string;
    isrc: string | null;
    name: string;
    artists: string;
    place_id: string;
    place_name: string | null;
  }[];
  const artists = new Set(track.artists.map(foldText));
  const title = normalizeTitle(track.name);
  const places = rows.filter(
    (r) =>
      r.uri === track.uri ||
      (track.isrc !== null && r.isrc === track.isrc) ||
      (normalizeTitle(r.name) === title && (JSON.parse(r.artists) as string[]).some((a) => artists.has(foldText(a))))
  );
  return [...new Set(places.map((r) => (r.place_id === LIKED_SONGS_ID ? "Liked Songs" : (r.place_name ?? "A playlist"))))];
}

// shortcut: "subgenres you like" = tags on at least 3 songs in your playlists; tune once gems have been tried out.
function likedGenres(): Set<string> {
  const rows = sql(
    `SELECT tag.genre FROM track_genre_tags tag JOIN tracks t ON t.id = tag.track_id
     WHERE t.uri IN (SELECT track_uri FROM place_tracks)
     GROUP BY tag.genre HAVING count(DISTINCT tag.track_id) >= 3`
  ).all() as { genre: string }[];
  return new Set(rows.map((r) => r.genre));
}

function storedTags(trackId: string): string[] {
  return (sql("SELECT genre FROM track_genre_tags WHERE track_id = ?").all(trackId) as { genre: string }[]).map(
    (r) => r.genre
  );
}

function storedPlays(uri: string) {
  return sql("SELECT playcount, listeners FROM lastfm_plays WHERE track_uri = ?").get(uri) as
    | { playcount: number | null; listeners: number | null }
    | undefined;
}

/** Every play count known for the artist's songs, one per song (the highest of its releases). */
function artistPlaycounts(artistId: string): number[] {
  const rows = sql(
    `SELECT t.isrc, t.name, l.playcount FROM artist_releases r
     JOIN release_tracks rt ON rt.release_id = r.id
     JOIN tracks t ON t.uri = rt.track_uri
     JOIN lastfm_plays l ON l.track_uri = rt.track_uri
     WHERE r.artist_id = ? AND l.playcount IS NOT NULL`
  ).all(artistId) as { isrc: string | null; name: string; playcount: number }[];
  const bySong = new Map<string, number>();
  for (const r of rows) bySong.set(songKey(r), Math.max(bySong.get(songKey(r)) ?? 0, r.playcount));
  return [...bySong.values()];
}

/**
 * A release's songs, fetched from Spotify the first time it's opened. Opening
 * it marks it seen.
 */
export async function getReleaseSongs(spotify: SpotifyClient, releaseId: string): Promise<ReleaseSong[]> {
  const release = releaseRow(releaseId);
  if (!release.tracks_fetched_at) {
    const tracks = await spotify.getAlbumLibraryTracks(releaseId);
    const insert = sql("INSERT OR REPLACE INTO release_tracks (release_id, position, track_uri) VALUES (?, ?, ?)");
    transaction(() => {
      tracks.forEach((track, position) => {
        // Album listings may lack the ISRC; don't overwrite a fuller copy from a playlist.
        const known = getTrack(track.uri);
        if (!known || !isCompleteTrack(known)) saveTrack(track);
        insert.run(releaseId, position, track.uri);
      });
      sql("UPDATE artist_releases SET tracks_fetched_at = ? WHERE id = ?").run(Date.now(), releaseId);
    });
  }
  sql("UPDATE artist_releases SET seen_at = ? WHERE id = ? AND seen_at IS NULL").run(Date.now(), releaseId);

  const others = sql(
    `SELECT r.name AS release_name, t.isrc, t.name FROM artist_releases r
     JOIN release_tracks rt ON rt.release_id = r.id JOIN tracks t ON t.uri = rt.track_uri
     WHERE r.artist_id = ? AND r.id != ?`
  ).all(release.artist_id, releaseId) as { release_name: string; isrc: string | null; name: string }[];
  const alsoOn = new Map<string, Set<string>>();
  for (const o of others) {
    // Matched by ISRC and by title, since album listings often lack the ISRC.
    for (const key of [o.isrc, `title:${normalizeTitle(o.name)}`]) {
      if (key) alsoOn.set(key, (alsoOn.get(key) ?? new Set()).add(o.release_name));
    }
  }

  const spread = artistPlaycounts(release.artist_id);
  const liked = likedGenres();
  return releaseTrackUris(releaseId).flatMap((uri) => {
    const track = getTrack(uri);
    if (!track) return [];
    const plays = storedPlays(uri);
    const playcount = plays?.playcount ?? null;
    const tags = storedTags(uri.slice("spotify:track:".length));
    return [
      {
        uri,
        name: track.name,
        artists: track.artists,
        durationMs: track.durationMs,
        inLibrary: libraryPlaces(track),
        alsoOn: [
          ...new Set([
            ...(track.isrc ? (alsoOn.get(track.isrc) ?? []) : []),
            ...(alsoOn.get(`title:${normalizeTitle(track.name)}`) ?? []),
          ]),
        ],
        lastfm: plays ?? null,
        lowPlays: playcount !== null && isLowPlays(playcount, spread),
        gem: playcount !== null && isGem(playcount, spread, tags, liked),
      },
    ];
  });
}

/**
 * Looks up Last.fm play counts for a release's songs that haven't been
 * looked up yet. Failed lookups aren't saved, so they're tried again later.
 */
export async function lookUpReleasePlays(releaseId: string): Promise<void> {
  const { artist_name } = releaseRow(releaseId);
  const save = sql(
    "INSERT OR REPLACE INTO lastfm_plays (track_uri, playcount, listeners, checked_at) VALUES (?, ?, ?, ?)"
  );
  for (const uri of releaseTrackUris(releaseId)) {
    if (storedPlays(uri)) continue;
    const track = getTrack(uri);
    if (!track) continue;
    let failed = false;
    // The digged artist, not the first credit: on a collaboration that may be someone else.
    const plays = await getTrackPlays(artist_name, track.name, () => (failed = true));
    if (!failed) save.run(uri, plays?.playcount ?? null, plays?.listeners ?? null, Date.now());
  }
}

export const hasArtist = (id: string) => Boolean(sql("SELECT 1 FROM artists WHERE id = ?").get(id));
export const hasRelease = (id: string) => Boolean(sql("SELECT 1 FROM artist_releases WHERE id = ?").get(id));
