import { caption, readLine } from "./caption";
import { narrator } from "./speech";
import { draft } from "./draft";

const free = Bun.argv.includes("--draft");
const inputs = free ? ["The account has been locked","There is not enough disk space","Your call starts in 12 minutes","Do you want to try again?","This file already exists","Please check your internet connection","The download failed","Only 4 attempts remain","The application is not responding","Do not delete this folder","You have 25 unread emails"] : [
  "Open settings", "Do not close this window", "Download completed", "Upload completed",
  "Your session expires in 7 minutes", "There are 6 new messages", "Could not connect to the server",
  "Save changes before closing?", "The meeting starts in 9 minutes", "File not found",
];
const start = performance.now();
const speak = free ? undefined : narrator();
console.log({ startupMs: Math.round(performance.now() - start) });
const timings: number[] = [];
const ocr: number[] = [];
let wrong = 0, review = 0;
for (const font of ["DejaVu-Sans", "Liberation-Sans"]) {
  for (const input of inputs) {
    const image = Bun.spawnSync(["magick", "-background", "white", "-fill", "#27282a", "-font", font,
      "-pointsize", "28", `label:${input}`, "-bordercolor", "white", "-border", "20x16", "png24:-"]);
    if (image.exitCode) throw new Error(image.stderr.toString());
    const t = performance.now();
    const text = await readLine(image.stdout, AbortSignal.timeout(1800));
    const readMs = Math.round(performance.now() - t);
    ocr.push(readMs);
    const ar = text && (caption(text) ?? (free ? await draft(text) : undefined));
    if (!ar) review++;
    const audioMs = ar && speak ? speak(ar) : undefined;
    const total = Math.round(performance.now() - t);
    if (text && text !== input) wrong++;
    if (ar) timings.push(total);
    console.log(JSON.stringify({ input, text, ar, readMs, total, audioMs }));
  }
}
function stats(a: number[]) {
  a.sort((x, y) => x - y);
  return { n: a.length, p50: a[Math.ceil(a.length / 2) - 1], p95: a[Math.ceil(a.length * 0.95) - 1], max: a.at(-1) };
}
console.log(JSON.stringify({ ocr: stats(ocr), accepted: stats(timings), wrong, review }));
if (wrong || !timings.length || (!free && review)) process.exitCode = 1;
