import { renderObservation } from "../../../src/observation-output";
import { watch, type Source } from "../stream";
import { guardedLine } from "./caption";

// Changes happen independently of polling. Include the wait for the next observation.
const states = [
  [0, "Open settings", "افتح الإعدادات"], [40, "Upload completed", "اكتمل الرفع"],
  [370, "Download completed", "اكتمل التنزيل"], [840, "Do not close this window", "لا تغلق هذه النافذة"],
  [1240, "Save changes?", "هل تريد حفظ التغييرات؟"], [1600, "Do not save changes", "[review]"],
  [2005, "File not found", "الملف غير موجود"],
 ] as const;
const frames = states.map(([at, text, ar]) => {
  const image = Bun.spawnSync(["magick", "-background", "white", "-fill", "black", "-font", "DejaVu-Sans",
    "-pointsize", "28", `label:${text}`, "-bordercolor", "white", "-border", "20x16", "png24:-"]);
  if (image.exitCode) throw new Error("Rendering failed");
  return { at, ar, image: image.stdout.toString("base64"), width: image.stdout.readUInt32BE(16), height: image.stdout.readUInt32BE(20) };
});
const start = performance.now();
const current = () => frames.findLast(f => performance.now() - start >= f.at)!;
const seen: typeof frames = [];
const target = { appId: "fixture", windowId: "row", workspace: 3, conversationId: "fixture", sessionId: "fixture" };
const source: Source = { target, revoked: new AbortController().signal, async observe() {
  const frame = current();
  if (seen.at(-1) !== frame) seen.push(frame);
  return renderObservation({ appId: target.appId, windowId: target.windowId, capturedAt: Date.now(),
    mimeType: "image/png", width: frame.width, height: frame.height, image: frame.image });
} };
let missed = 0, captions = 0, review = 0;
let lastCaption: string | undefined;
const stats = await watch(source, guardedLine(png => frames.find(f => f.image === png)?.at, () => current().at), ({ sequence, label }) => {
  const frame = seen[sequence - 1]!;
  if (label === "[changed]") { missed++; return; }
  if (label !== frame.ar || current() !== frame) throw new Error("Stale or incorrect translation");
  if (label === "[review]") review++;
  else { captions++; lastCaption = label; }
  console.log({ label, changeToCaptionMs: Math.round(performance.now() - start - frame.at) });
}, 11);
const { published: callbacks, ...counts } = stats;
console.log({ ...counts, callbacks, captions, review, changedBeforeNextPoll: missed, neverObserved: frames.length - seen.length });
if (!captions || lastCaption !== frames.at(-1)!.ar) throw new Error("Final caption missing");
