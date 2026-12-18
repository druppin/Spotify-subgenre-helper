"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SoundsLikePlaylist, SoundsLikePlaylistDetail } from "@/lib/localAudio";
import { CloseIcon } from "./Icons";

/** A button that opens the window for choosing which playlists count for "Sounds like". */
export function SoundsLikePlaylistsButton({ className, children }: { className: string; children: ReactNode }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={className}
        onClick={() => {
          setOpen(true);
          dialogRef.current?.showModal();
        }}
      >
        {children}
      </button>
      <dialog
        ref={dialogRef}
        onClose={() => setOpen(false)}
        aria-labelledby="sounds-like-title"
        className="m-auto w-full max-w-2xl overflow-hidden rounded-xl bg-panel p-0 text-ink shadow-[0_24px_60px_rgba(0,0,0,0.45)] backdrop:bg-black/60"
      >
        <div className="band flex items-center justify-between px-6 py-3.5">
          <h2 id="sounds-like-title" className="font-narrow text-xl font-bold">
            Sounds like playlists
          </h2>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-raised"
            aria-label="Close"
          >
            <CloseIcon size={16} />
          </button>
        </div>
        {/* Mounted on open so it shows the library as it is now. */}
        {open && <PlaylistList />}
      </dialog>
    </>
  );
}

function PlaylistList() {
  const [playlists, setPlaylists] = useState<SoundsLikePlaylist[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/sounds-like/playlists")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`Couldn't load playlists (${res.status}).`))))
      .then((data: { playlists: SoundsLikePlaylist[] }) => setPlaylists(data.playlists), (err: Error) => setError(err.message));
  }, []);

  const toggle = async (id: string, excluded: boolean) => {
    setError(null);
    setPlaylists((list) => list?.map((p) => (p.id === id ? { ...p, excluded } : p)) ?? null);
    const res = await fetch("/api/sounds-like/playlists", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, excluded }),
    }).catch(() => null);
    if (!res?.ok) {
      setPlaylists((list) => list?.map((p) => (p.id === id ? { ...p, excluded: !excluded } : p)) ?? null);
      setError("Couldn't save that change.");
    }
  };

  const opened = openId && playlists?.find((p) => p.id === openId);
  if (opened) {
    return <PlaylistDetail playlist={opened} onBack={() => setOpenId(null)} onToggle={(excluded) => toggle(opened.id, excluded)} />;
  }

  return (
    <div className="max-h-[75vh] space-y-3 overflow-y-auto p-6">
      <p className="text-sm text-muted">
        Ticked playlists can be suggested as &ldquo;Sounds like&rdquo; a song. <b className="text-ink-2">Alike</b> is, on
        average, how much each song in a playlist sounds like every other song in it, 0&ndash;10. All its songs are
        compared. 0 is what a playlist of songs picked at random from your library would score. Catch-all and holding
        playlists score low and are good ones to untick. Click a playlist to see why.
      </p>
      {error && <p className="text-sm text-danger">{error}</p>}
      {!playlists && !error && <p className="text-sm text-muted">Loading…</p>}
      {playlists?.length === 0 && <p className="text-sm text-muted">No playlists downloaded yet.</p>}
      {playlists && playlists.length > 0 && (
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted">
            <tr>
              <th className="w-10 pb-2 font-normal">Counts</th>
              <th className="pb-2 font-normal">Playlist</th>
              <th className="w-32 pb-2 font-normal">Alike</th>
              <th className="pb-2 text-right font-normal">Listened to</th>
            </tr>
          </thead>
          <tbody>
            {playlists.map((p) => (
              <tr key={p.id} className="border-t border-line">
                <td className="py-1.5">
                  <input
                    type="checkbox"
                    checked={!p.excluded}
                    onChange={(e) => toggle(p.id, !e.target.checked)}
                    aria-label={`${p.name} counts for Sounds like`}
                  />
                </td>
                <td className="py-1.5">
                  <button
                    type="button"
                    onClick={() => setOpenId(p.id)}
                    className={`text-left hover:underline ${p.excluded ? "text-muted line-through" : ""}`}
                  >
                    {p.name}
                  </button>
                </td>
                <td className="py-1.5">
                  {p.cohesion === null ? (
                    <span className="text-xs text-muted" title="Fewer than 3 of its songs have been listened to.">
                      too few
                    </span>
                  ) : (
                    <Score value={p.cohesion} />
                  )}
                </td>
                <td className="py-1.5 text-right text-muted">
                  {p.listened} of {p.songs}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Score({ value }: { value: number }) {
  return (
    <span className="flex items-center gap-2 whitespace-nowrap">
      <span className="relative inline-block h-1 w-14 shrink-0 rounded-full bg-current/25" aria-hidden>
        <span className="absolute inset-y-0 left-0 rounded-full bg-current" style={{ width: `${Math.max(0, Math.min(100, value * 10))}%` }} />
      </span>
      {value}/10
    </span>
  );
}

// Group colours, by index; groups beyond these reuse them.
const GROUP_COLOURS = ["bg-sky-400", "bg-amber-400", "bg-emerald-400", "bg-fuchsia-400"];

function GroupDot({ group }: { group: number }) {
  return <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${GROUP_COLOURS[group % GROUP_COLOURS.length]}`} aria-hidden />;
}

function PlaylistDetail({
  playlist,
  onBack,
  onToggle,
}: {
  playlist: SoundsLikePlaylist;
  onBack: () => void;
  onToggle: (excluded: boolean) => void;
}) {
  const [detail, setDetail] = useState<SoundsLikePlaylistDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/sounds-like/playlists/${encodeURIComponent(playlist.id)}`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`Couldn't load the playlist (${res.status}).`))))
      .then(setDetail, (err: Error) => setError(err.message));
  }, [playlist.id]);

  const split = detail && detail.groups.length > 1;
  return (
    <div className="max-h-[75vh] space-y-4 overflow-y-auto p-6">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={onBack} className="rounded-md border border-line-strong px-3 py-1 text-sm hover:border-ink-2">
          ← All playlists
        </button>
        <h3 className="flex-1 font-narrow text-lg font-bold">{playlist.name}</h3>
        {playlist.cohesion !== null && (
          <span className="text-sm">
            Alike <Score value={playlist.cohesion} />
          </span>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={!playlist.excluded} onChange={(e) => onToggle(!e.target.checked)} />
          Counts for Sounds like
        </label>
      </div>
      {error && <p className="text-sm text-danger">{error}</p>}
      {!detail && !error && <p className="text-sm text-muted">Comparing every song with every other…</p>}
      {detail && (
        <>
          {split && (
            <section className="space-y-2">
              <p className="text-sm text-muted">
                It holds {detail.groups.length} groups of songs that sound alike. Each is named by the genre tags more common in
                it than in the rest of the playlist, and shown by the songs at its middle. Each group is tighter than the
                playlist as a whole, so it could be split.
              </p>
              <ul className="space-y-1.5">
                {detail.groups.map((g, i) => (
                  <li key={i} className="rounded-md bg-raised px-2.5 py-1.5 text-sm">
                    <span className="flex flex-wrap items-center gap-x-2">
                      <GroupDot group={i} />
                      <span className="font-semibold text-ink-2">{g.label}</span>
                      <span className="text-muted">{g.size} songs</span>
                      {g.cohesion !== null && <span className="text-muted">{g.cohesion}/10</span>}
                      {g.mix && !g.label.includes(g.mix) && <span className="text-muted">{g.mix} mixes</span>}
                    </span>
                    <span className="block text-xs text-muted">like {g.examples.join(", ")}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <p className="text-sm text-muted">
            <b className="text-ink-2">Fit</b> is how much each song sounds like the rest of this playlist, on the same
            0&ndash;10 scale; odd ones out are at the bottom. Where another playlist suits a song clearly better, it&apos;s
            named. Tags and mix density are there to help tell why.
          </p>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th className="pb-2 font-normal">Song</th>
                <th className="w-28 pb-2 font-normal">Fit</th>
                <th className="pb-2 font-normal">Tags · mix</th>
              </tr>
            </thead>
            <tbody>
              {detail.songs.map((song) => (
                <tr key={song.trackId} className="border-t border-line align-top">
                  <td className="py-1.5 pr-3">
                    <span className="flex items-center gap-2">
                      {split && song.group !== null && <GroupDot group={song.group} />}
                      <span className="font-semibold text-ink-2">{song.name}</span>
                    </span>
                    <span className="block text-xs text-muted">{song.artists}</span>
                    {song.closest && <span className="block text-xs text-muted">closest: {song.closest}</span>}
                    {song.betterHome && (
                      <span className="block text-xs text-muted">
                        sounds more like <b className="text-ink-2">{song.betterHome.name}</b> ({song.betterHome.fit})
                      </span>
                    )}
                  </td>
                  <td className="py-1.5">
                    {song.fit === null ? <span className="text-xs text-muted">not listened to</span> : <Score value={song.fit} />}
                  </td>
                  <td className="py-1.5 text-xs text-muted">
                    {song.tags.length > 0 ? song.tags.join(", ") : "no tags"}
                    {song.density && (
                      <span className="block" title={`Sparseness ${song.density.sparseness}: above 0 is sparser than typical, below is denser.`}>
                        {song.density.label} mix
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
