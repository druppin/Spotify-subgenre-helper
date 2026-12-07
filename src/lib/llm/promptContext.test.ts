import { test } from "node:test";
import assert from "node:assert/strict";
import { promptContext } from "./promptContext.ts";
import type { TrackContext } from "./types";

test("no Spotify-sourced field reaches the AI", () => {
  const context: TrackContext = {
    trackId: "SPOTIFY_ID",
    trackName: "SPOTIFY_TITLE",
    artistNames: ["SPOTIFY_ARTIST"],
    albumName: "SPOTIFY_ALBUM",
    releaseDate: "SPOTIFY_DATE",
    artistGenres: ["SPOTIFY_GENRE"],
    recordLabel: "Hospital",
    lastfmTrackTags: ["drum and bass"],
    lastfmArtistTags: [],
    lastfmArtistBio: null,
    musicbrainz: { matchedRecording: "Title — Artist", recordingTags: [], releaseGroupGenres: [], artistGenres: [] },
    audioFeatures: null,
  };
  const sent = JSON.stringify(promptContext(context));
  assert.doesNotMatch(sent, /SPOTIFY_/);
  assert.match(sent, /Title — Artist/);
  assert.match(sent, /drum and bass/);
});
