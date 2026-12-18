import { test } from "node:test";
import assert from "node:assert/strict";
import { EMBEDDING_SIZE, melFrame, melPatches, distinctiveTags, PATCH_SIZE, playlistCohesion, playlistFits, scaler, similarities, songFits, soundGroups, soundsLike } from "./soundsLike.ts";

test("mel bands match Essentia's TensorflowInputMusiCNN", () => {
  // Tones at 100 Hz, 1, 3 and 6.5 kHz; expected values from Essentia 2.1.
  const frame = Array.from({ length: 512 }, (_, n) =>
    [[0.5, 100], [0.3, 1000], [0.2, 3000], [0.1, 6500]].reduce((s, [a, hz]) => s + a * Math.sin((2 * Math.PI * hz * n) / 16000), 0)
  );
  const bands = melFrame(frame);
  for (const [band, expected] of [[2, 6.0899], [5, 2.3123], [30, 5.0027], [50, 0], [90, 3.7811]]) {
    assert.ok(Math.abs(bands[band] - expected) < 1e-3, `band ${band}: ${bands[band]} vs ${expected}`);
  }
});

test("patches: whole ones only", () => {
  assert.equal(melPatches(new Float32Array(16000)).count, 0);
  // 10 s gives 626 frames: patches start every 62 frames (0 to 496) while 128 fit.
  const { data, count } = melPatches(new Float32Array(160000));
  assert.equal(count, 9);
  assert.equal(data.length, 9 * PATCH_SIZE);
});

test("the closest songs' playlists vote", () => {
  // Two clusters of songs, each a shared pattern plus a little noise.
  const vector = (cluster: number, noise: number) =>
    Float32Array.from({ length: EMBEDDING_SIZE }, (_, i) => Math.sin(i * (cluster + 1) * 0.37) + Math.sin(i * 13.1 + noise) * 0.1);
  const library = [
    ...Array.from({ length: 6 }, (_, i) => ({ embedding: vector(0, i), playlists: ["Liquid", "Dnb"] })),
    ...Array.from({ length: 10 }, (_, i) => ({ embedding: vector(1, i + 10), playlists: ["Techno"] })),
  ];
  const result = soundsLike(vector(0, 99), library)!;
  // Techno holds the other 4, fewer than 10 random songs would (6.25).
  assert.deepEqual(result.playlists, [
    { name: "Dnb", songs: 6, typical: 3.8 },
    { name: "Liquid", songs: 6, typical: 3.8 },
  ]);
  assert.equal(soundsLike(vector(0, 1), library.slice(0, 5)), null);
});

test("cohesion: a tight playlist scores high, random songs about 0", () => {
  const random = (seed: number) => Float32Array.from({ length: EMBEDDING_SIZE }, (_, i) => Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453 % 1);
  const tight = (seed: number) => Float32Array.from({ length: EMBEDDING_SIZE }, (_, i) => Math.sin(i * 0.37) + random(seed)[i] * 0.2);
  const library = [...Array.from({ length: 40 }, (_, i) => random(i)), ...Array.from({ length: 10 }, (_, i) => tight(100 + i))];
  const scaled = scaler(library.map((embedding) => ({ embedding })));
  const loose = playlistCohesion(library.slice(0, 40).map(scaled))!;
  const close = playlistCohesion(library.slice(40).map(scaled))!;
  assert.ok(loose < 1, `random: ${loose}`);
  assert.ok(close > 5, `tight: ${close}`);
  assert.equal(playlistCohesion(library.slice(0, 2).map(scaled)), null);
});

test("detail: fits rank the outlier last, groups split clusters, the outlier's better home is found", () => {
  const noise = (seed: number, i: number) => (Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453) % 1;
  const a = (seed: number) => Float32Array.from({ length: EMBEDDING_SIZE }, (_, i) => Math.sin(i * 0.37) + noise(seed, i) * 0.3);
  const b = (seed: number) => Float32Array.from({ length: EMBEDDING_SIZE }, (_, i) => Math.cos(i * 1.91) + noise(seed, i) * 0.3);
  const random = Array.from({ length: 30 }, (_, s) => Float32Array.from({ length: EMBEDDING_SIZE }, (_, i) => noise(500 + s, i)));
  const playlistA = [...Array.from({ length: 8 }, (_, s) => a(s)), b(99)];
  const playlistB = Array.from({ length: 8 }, (_, s) => b(100 + s));
  const scaled = scaler([...playlistA, ...playlistB, ...random].map((embedding) => ({ embedding })));
  const va = playlistA.map(scaled);
  const fits = songFits(similarities(va));
  assert.equal(fits.reduce((m, f, i) => (f.fit < fits[m].fit ? i : m), 0), 8);

  const mixed = [...playlistA.slice(0, 8), ...playlistB].map(scaled);
  const groups = soundGroups(mixed, similarities(mixed));
  assert.equal(new Set(groups.slice(0, 8)).size, 1);
  assert.equal(new Set(groups.slice(8)).size, 1);
  assert.notEqual(groups[0], groups[8]);

  const sum = (vs: Float64Array[]) => vs.reduce((s, v) => s.map((x, i) => x + v[i]), new Float64Array(EMBEDDING_SIZE));
  const homes = playlistFits(va[8], [
    { name: "A", sum: sum(va), size: va.length, member: true },
    { name: "B", sum: sum(playlistB.map(scaled)), size: playlistB.length, member: false },
  ]);
  assert.equal(homes[0].name, "B");
});

test("group labels: shared tags drop out, the group's own tags stay", () => {
  const riddim = [["dubstep", "riddim"], ["dubstep", "riddim", "bass house"], ["dubstep", "riddim"]];
  const melodic = [["dubstep", "melodic dubstep"], ["dubstep", "melodic dubstep", "bass house"], ["dubstep", "bass house"]];
  assert.deepEqual(distinctiveTags(riddim, melodic), ["riddim"]);
  assert.deepEqual(distinctiveTags(melodic, riddim), ["melodic dubstep", "bass house"]);
  assert.deepEqual(distinctiveTags([["dubstep"]], [["dubstep"]]), []);
});
