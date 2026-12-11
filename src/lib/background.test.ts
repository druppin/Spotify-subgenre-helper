import { test } from "node:test";
import assert from "node:assert/strict";
import { inForeground, runInBackground, shouldYield, takeYielded } from "./background.ts";

test("background work yields only while foreground work is running", async () => {
  assert.equal(await runInBackground(async () => shouldYield()), false);
  let release!: () => void;
  const fg = inForeground(() => new Promise<void>((r) => (release = r)));
  assert.equal(await runInBackground(async () => shouldYield()), true);
  assert.equal(shouldYield(), false, "foreground callers never yield");
  assert.equal(takeYielded(), true);
  assert.equal(takeYielded(), false);
  release();
  await fg;
  assert.equal(await runInBackground(async () => shouldYield()), false);
});

test("a build started by background work doesn't count as foreground", async () => {
  await runInBackground(() =>
    inForeground(async () => assert.equal(await runInBackground(async () => shouldYield()), false))
  );
});
