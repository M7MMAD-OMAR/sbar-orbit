import { fixture, type colors } from "./demo";
import { watch } from "./stream";
import { z } from "zod";

// Both policies see the same change pattern and discard exact repeats.
const trace: (keyof typeof colors)[] = ["red", "red", "green", "blue", "blue"];
const service = async () => { await Bun.sleep(850); return "done"; };
const block = z.object({ content: z.array(z.object({ data: z.string() }).passthrough().or(z.object({ text: z.string() }))),
  structuredContent: z.object({ capturedAt: z.number() }) });
async function fifo() {
  const source = fixture(trace);
  let last = "", ageMs = 0, started = 0;
  let queue = Promise.resolve();
  for (let i = 0; i < trace.length; i++) {
    if (i) await Bun.sleep(250);
    const { workspace: _, ...ids } = source.target;
    const frame = block.parse(await source.observe({ ...ids, format: "image" }, source.revoked));
    const image = frame.content[0];
    if (!image || !("data" in image)) throw new Error("Expected PNG");
    if (image.data === last) continue;
    last = image.data;
    queue = queue.then(async () => {
      started++;
      await service();
      ageMs = Date.now() - frame.structuredContent.capturedAt;
    });
  }
  await queue;
  return { ageMs, started };
}

for (const policy of ["fifo", "latest"]) {
  const start = performance.now();
  let ageMs = 0;
  const stats = policy === "fifo" ? await fifo() : await watch(fixture(trace), service, v => {
    if (v.sequence === 3) ageMs = v.ageMs;
  }, trace.length);
  if (policy === "latest" && !ageMs) throw new Error("Final frame lost");
  console.log({ policy, ...stats, finalAgeMs: "ageMs" in stats ? stats.ageMs : ageMs, elapsedMs: Math.round(performance.now() - start) });
}
