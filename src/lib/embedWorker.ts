import { execFile } from "child_process";
import { promisify } from "util";
import { parentPort, workerData } from "worker_threads";
import type { InferenceSession } from "onnxruntime-web";
import { EMBEDDING_SIZE, melPatches, PATCH_FRAMES, PATCH_SIZE } from "@/lib/soundsLike";

/*
 * Listens to songs with the sound model off the server's main thread: the
 * mel spectrogram and each model batch take seconds of solid CPU, and on the
 * main thread every request waited behind them. Started by localAudio.ts,
 * which sends { id, file } and gets back { id, embedding } or { id, error }.
 */

const run = promisify(execFile);
// Patches the model takes at once.
const BATCH = 32;
const modelPath: string = workerData.modelPath;
let session: Promise<InferenceSession> | undefined;

/** The sound model's numbers for a whole file, averaged over its patches; null if it's too short. */
async function embedFile(file: string): Promise<Float32Array | null> {
  const { stdout } = await run("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], {
    encoding: "buffer",
    // About 4 MB a minute.
    maxBuffer: 1024 * 1024 * 1024,
  });
  const pcm = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.byteLength - (stdout.byteLength % 4)));
  const { data, count } = melPatches(pcm);
  if (count === 0) return null;
  const ort = await import("onnxruntime-web");
  session ??= ort.InferenceSession.create(modelPath);
  // A failed load is tried again next time.
  session.catch(() => (session = undefined));
  const model = await session;
  const sum = new Float32Array(EMBEDDING_SIZE);
  for (let start = 0; start < count; start += BATCH) {
    const n = Math.min(BATCH, count - start);
    const input = new ort.Tensor("float32", data.subarray(start * PATCH_SIZE, (start + n) * PATCH_SIZE), [n, PATCH_FRAMES, PATCH_SIZE / PATCH_FRAMES]);
    const { embeddings } = await model.run({ melspectrogram: input });
    const values = embeddings.data as Float32Array;
    for (let i = 0; i < values.length; i++) sum[i % EMBEDDING_SIZE] += values[i] / count;
  }
  return sum;
}

parentPort?.on("message", async ({ id, file }: { id: number; file: string }) => {
  try {
    parentPort!.postMessage({ id, embedding: await embedFile(file) });
  } catch (err) {
    parentPort!.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
});
