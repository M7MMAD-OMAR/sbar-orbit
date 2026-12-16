import { caption, readLine } from "./caption";
import { draft } from "./draft";
import { listener, narrator } from "./speech";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const flags = new Set(Bun.argv.slice(2));
const start = performance.now();
const speak = flags.has("--voice") ? narrator() : undefined;
const listen = flags.has("--listen") ? listener() : undefined;
const folder = speak ? await mkdtemp(join(tmpdir(), "orbit-voice-")) : undefined;
const elapsed = (t: number) => Math.round(performance.now() - t);
let sequence = 0;
console.log(JSON.stringify({ readyMs: elapsed(start), folder }));

// Trusted local operator supplies one line at a time. Never pipe model output back as commands.
for await (const line of console) {
  if (!line.trim()) continue;
  const t = performance.now();
  try {
    if (line.startsWith("wav ") && listen) {
      const path = line.slice(4);
      if (Bun.file(path).size > 2_000_000) throw new Error("Oversize WAV");
      const result = await listen(path, partial => console.log(JSON.stringify({ partial, ms: elapsed(t) })));
      console.log(JSON.stringify({ ...result, review: true }));
      continue;
    }
    let text: string | undefined;
    if (line.startsWith("png ")) {
      const file = Bun.file(line.slice(4));
      if (file.size > 1_000_000) throw new Error("Oversize image");
      text = await readLine(await file.bytes(), AbortSignal.timeout(1800));
    } else if (line.startsWith("text ")) text = line.slice(5).trim();
    else throw new Error("Use text, png or enabled wav input");
    const ar = text && caption(text);
    if (!ar) {
      const candidate = text && flags.has("--draft") ? await draft(text) : undefined;
      console.log(JSON.stringify({ review: true, text, draft: candidate, ms: elapsed(t) }));
      continue;
    }
    const captionMs = elapsed(t);
    console.log(JSON.stringify({ text, ar, captionMs }));
    if (folder && speak) {
      const path = join(folder, `${++sequence}.wav`);
      const audioMs = speak(ar, path);
      console.log(JSON.stringify({ path, audioMs, readyMs: elapsed(t) }));
    }
  } catch { console.log(JSON.stringify({ review: true, error: "Input unavailable", ms: elapsed(t) })); }
}
