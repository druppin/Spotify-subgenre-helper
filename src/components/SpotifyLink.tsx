import { SpotifyIcon } from "./Icons";

/** The open.spotify.com page for a Spotify URI ("spotify:track:ID"), which opens the Spotify app when it's installed. */
export function spotifyUrl(uri: string): string {
  const [, kind, id] = uri.split(":");
  return `https://open.spotify.com/${kind}/${id}`;
}

/**
 * A link back to an item on Spotify, which Spotify's Developer Policy asks
 * for wherever its names or art are shown. 21px is the guidelines' minimum
 * icon size; smaller is the user's call (playlist names). `label` shows the
 * words too; `tone` replaces the colours, for coloured backgrounds.
 */
export function SpotifyLink({
  uri,
  label = false,
  size = 21,
  tone = "text-muted hover:text-ink",
}: {
  uri: string;
  label?: boolean;
  size?: number;
  tone?: string;
}) {
  return (
    <a
      href={spotifyUrl(uri)}
      target="_blank"
      rel="noreferrer"
      title="Play on Spotify"
      aria-label={label ? undefined : "Play on Spotify"}
      onClick={(e) => e.stopPropagation()}
      className={`inline-flex flex-shrink-0 items-center gap-1.5 rounded ${tone}`}
    >
      <SpotifyIcon size={size} />
      {label && <span className="text-[13px] font-semibold">Play on Spotify</span>}
    </a>
  );
}
