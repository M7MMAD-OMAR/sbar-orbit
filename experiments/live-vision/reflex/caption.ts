import type { Decide } from "../stream";

// Exact, reviewed UI language only. A question must never become an instruction.
const ui = new Map<string, string>([
  ["open settings", "افتح الإعدادات"], ["please open the settings window", "افتح نافذة الإعدادات من فضلك"],
  ["save changes?", "هل تريد حفظ التغييرات؟"], ["save changes before closing?", "هل تريد حفظ التغييرات قبل الإغلاق؟"],
  ["save file", "احفظ الملف"], ["cancel", "إلغاء"], ["retry", "إعادة المحاولة"],
  ["upload completed", "اكتمل الرفع"], ["download completed", "اكتمل التنزيل"],
  ["your file is ready", "ملفك جاهز"], ["network connection lost", "انقطع الاتصال بالشبكة"],
  ["could not connect to the server", "تعذر الاتصال بالخادم"], ["do not close this window", "لا تغلق هذه النافذة"],
  ["incorrect password", "كلمة المرور غير صحيحة"], ["access denied", "رفض الوصول"],
  ["file not found", "الملف غير موجود"], ["changes saved", "حفظت التغييرات"],
]);

export function caption(text: string) {
  const line = text.trim().replace(/ +/g, " ").toLowerCase().replace(/[.]$/, "");
  const timed = /^(your session expires|the meeting starts) in ([3-9]|10) minutes$/.exec(line);
  if (timed) return `${timed[1] === "your session expires" ? "تنتهي جلستك" : "يبدأ الاجتماع"} بعد ${timed[2]} دقائق`;
  const count = /^there are ([3-9]|10) new messages$/.exec(line);
  if (count) return `لديك ${count[1]} رسائل جديدة`;
  return ui.get(line);
}

export function parseWords(tsv: string) {
  const words: string[] = [];
  for (const line of tsv.split("\n")) {
    const fields = line.split("\t");
    if (fields[0] !== "5") continue;
    const confidence = Number(fields[10]);
    if (!(confidence >= 85 && confidence <= 100) || fields.length !== 12 || !fields[11]?.trim()) return;
    words.push(fields[11].trim());
  }
  if (words.length) return words.join(" ");
}

// Input must be a single, already isolated English UI line, not a desktop screenshot.
export async function readLine(png: Uint8Array, signal: AbortSignal) {
  signal.throwIfAborted();
  const b = Buffer.from(png);
  if (b.length < 33 || b.length > 1_000_000 || b.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452" ||
      b.readUInt32BE(16) > 2048 || b.readUInt32BE(20) > 160) throw new Error("Expected a cropped PNG line");
  const proc = Bun.spawn(["tesseract", "stdin", "stdout", "-l", "eng", "--psm", "7", "tsv"], {
    stdin: b, stdout: "pipe", stderr: "ignore", env: { PATH: process.env.PATH, OMP_THREAD_LIMIT: "1" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
  });
  const [tsv, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  signal.throwIfAborted();
  if (code !== 0) throw new Error("Line OCR failed");
  return parseWords(tsv);
}

// A host must invalidate the revision on every damage event, even between polls.
export function guardedLine(captured: (png: string) => number | undefined, current: () => number,
  decide: Decide = decideLine): Decide {
  return async (png, signal) => {
    const before = captured(png);
    if (before === undefined || before !== current()) return "[changed]";
    const label = await decide(png, signal);
    signal.throwIfAborted();
    return current() === before ? label : "[changed]";
  };
}

export const decideLine: Decide = async (png, signal) => {
  const text = await readLine(Buffer.from(png, "base64"), signal);
  return (text && caption(text)) || "[review]";
};
