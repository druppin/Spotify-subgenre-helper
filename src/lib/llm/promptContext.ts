import type { TrackContext } from "./types";

/**
 * The part of a song's context the AI may see. Spotify's Developer Policy
 * bans feeding Spotify Content (track, artist and album names, dates, IDs)
 * into an AI model, so Spotify data is only a lookup key for other sources
 * and only what those sources return is sent. A list of what to keep rather
 * than what to drop, so a field added to TrackContext stays out until it's
 * added here on purpose. Without a MusicBrainz match the AI gets no title or
 * artist at all, only tags and sound.
 */
export function promptContext(c: TrackContext) {
  return {
    // MusicBrainz's own "Title — Artist" for the recording it matched.
    matchedRecording: c.musicbrainz.matchedRecording,
    recordLabel: c.recordLabel,
    lastfmTrackTags: c.lastfmTrackTags,
    lastfmArtistTags: c.lastfmArtistTags,
    lastfmArtistBio: c.lastfmArtistBio,
    lastfmArtistCheck: c.lastfmArtistCheck,
    musicbrainz: c.musicbrainz,
    audioFeatures: c.audioFeatures,
    mixDensity: c.mixDensity,
    soundsLike: c.soundsLike,
    // The user's own Mixxx analysis, not Spotify Content.
    mixxx: c.mixxx,
  };
}
