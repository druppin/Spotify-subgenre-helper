import { SpotifyIcon } from "./Icons";

/** The open.spotify.com page for a Spotify URI ("spotify:track:ID"), which opens the Spotify app when it's installed. */
export function spotifyUrl(uri: string): string {
  const [, kind, id] = uri.split(":");
  return `https://open.spotify.com/${kind}/${id}`;
}

/**
 * A link back to an item on Spotify, which Spotify's Developer Policy asks
 * for wherever its names or art are shown. The icon is never under 21px
 * (the guidelines' minimum); `label` shows the words too.
 */
export function SpotifyLink({ uri, label = false }: { uri: string; label?: boolean }) {
  return (
    <a
      href={spotifyUrl(uri)}
      target="_blank"
      rel="noreferrer"
      title="Play on Spotify"
      aria-label={label ? undefined : "Play on Spotify"}
      onClick={(e) => e.stopPropagation()}
      className="inline-flex flex-shrink-0 items-center gap-1.5 rounded text-muted hover:text-ink"
    >
      <SpotifyIcon size={21} />
      {label && <span className="text-[13px] font-semibold">Play on Spotify</span>}
    </a>
  );
}
