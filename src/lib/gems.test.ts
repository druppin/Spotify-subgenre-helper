import { test } from "node:test";
import assert from "node:assert/strict";
import { isGem, isLowPlays } from "./gems.ts";

const spread = [100, 200, 5_000, 40_000, 90_000, 300_000, 1_000_000, 2_000_000];

test("low plays means the bottom quarter of the artist's songs", () => {
  assert.equal(isLowPlays(150, spread), true);
  assert.equal(isLowPlays(40_000, spread), false);
  // Too few songs known to say.
  assert.equal(isLowPlays(1, [1, 2, 3]), false);
});

test("a gem needs low plays and a liked subgenre", () => {
  const liked = new Set(["liquid funk"]);
  assert.equal(isGem(150, spread, ["liquid funk"], liked), true);
  assert.equal(isGem(150, spread, ["gabber"], liked), false);
  assert.equal(isGem(150, spread, [], liked), false);
  assert.equal(isGem(2_000_000, spread, ["liquid funk"], liked), false);
});
