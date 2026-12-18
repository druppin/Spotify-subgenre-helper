import { test } from "node:test";
import assert from "node:assert/strict";
import { trackArgs } from "./mixxx.ts";

test("Cratekeeper is asked by Spotify ID and/or both names, never with half a name", () => {
  assert.deepEqual(trackArgs({ spotifyId: "abc" }), ["-m", "cratekeeper_trackinfo", "--spotify-id", "abc"]);
  assert.deepEqual(trackArgs({ spotifyId: "abc", artist: "A", title: "T" }),
    ["-m", "cratekeeper_trackinfo", "--spotify-id", "abc", "--artist", "A", "--title", "T"]);
  assert.deepEqual(trackArgs({ artist: "A", title: "T" }), ["-m", "cratekeeper_trackinfo", "--artist", "A", "--title", "T"]);
  assert.equal(trackArgs({ artist: "A" }), null);
  assert.equal(trackArgs({}), null);
});
