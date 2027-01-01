import { join } from "node:path";
import { randomInt } from "node:crypto";
import { z } from "zod";
import { commandLanguage } from "../src/command-language";
import { reviewRequest, reviewSequence } from "../src/review-request";
import { checkPngFrame } from "../src/png-frame";

const target = { appId: z.string(), windowId: z.string() };
const frame = z.object({ ...target, data: z.string(), width: z.number().int().positive(), height: z.number().int().positive() });
const plan = z.object({ arguments: z.object({ requestId: z.string().uuid(), actions: z.tuple([z.object(target).passthrough()]) }) });
const stages = ["share", "approve", "verify"] as const;
const clear = "\u001b[2J\u001b[H";
const graphics = (body: string) => `\u001b_G${body}\u001b\\`;
const remove = (id: number) => graphics(`a=d,d=I,i=${id},q=2`);
const reviewText = {
  en: {
    stage: { share: "SHARE", approve: "APPROVE", verify: "VERIFY" },
    task: "Task", app: "App", window: "Window", before: "Before", after: "After", pixels: "px",
    share: "This server may forward the full image and task. Share only if trusted.",
    approve: "Perform exactly this action?",
    verify: "Input sent. Confirm only if the result below matches the task.",
    prompt: (code: string, stage: typeof stages[number]) => `If image is clear, type ${code} to ${stage}. Any other key cancels.`,
    waiting: "Waiting for the isolated session...",
    pending: "Waiting for Orbit... Press any key to cancel.",
    canceled: (completed: number, total: number) => `Review canceled. ${completed}/${total} confirmed. Check the application before retrying.`,
    confirmed: "Outcome confirmed.",
    incomplete: "Review incomplete. Check the application before retrying.",
  },
  ar: {
    stage: { share: "المشاركة", approve: "الموافقة", verify: "التحقق" },
    task: "المهمة", app: "التطبيق", window: "النافذة", before: "قبل", after: "بعد", pixels: "بكسل",
    share: "قد يعيد الخادم إرسال الصورة كاملة ونص المهمة. شاركهما فقط إذا كنت تثق به.",
    approve: "هل تريد تنفيذ هذا الإجراء كما هو؟",
    verify: "أرسل Orbit الإدخال. تحقق من أن النتيجة تطابق المهمة قبل التأكيد.",
    prompt: (code: string, stage: typeof stages[number]) => {
      const purpose = { share: "المشاركة", approve: "الموافقة", verify: "تأكيد النتيجة" }[stage];
      return `إذا كانت الصورة واضحة، اكتب ${code} من أجل ${purpose}.\r\nاضغط أي مفتاح آخر للإلغاء.`;
    },
    waiting: "في انتظار الجلسة المعزولة...",
    pending: "في انتظار Orbit... اضغط أي مفتاح للإلغاء.",
    canceled: (completed: number, total: number) => `ألغيت المراجعة. المهام المؤكدة ${completed}/${total}. افحص التطبيق قبل إعادة المحاولة.`,
    confirmed: "تم تأكيد النتيجة.",
    incomplete: "لم تكتمل المراجعة. افحص التطبيق قبل إعادة المحاولة.",
  },
};

// Render all provider strings as ASCII JSON, including controls and bidi overrides.
function literal(value: unknown) {
  return JSON.stringify(value).replace(/[^ -~]/g, char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
}

export function reviewer(sessionId: string, current?: { number: number; total: number; task: string }, locale: keyof typeof reviewText = "en") {
  const copy = reviewText[locale];
  let index = 0;
  let before: z.output<typeof frame> | undefined;
  let action = "", requestId = "", task = "";
  return (document: unknown, columns: number, rows: number) => {
    const { stage, nonce, evidence } = z.object({ stage: z.enum(stages), sessionId: z.literal(sessionId),
      nonce: z.string().uuid(), evidence: z.unknown() }).parse(document);
    if (stage !== stages[index++] || columns < 80 || rows < 25) throw new Error();
    let details: string[];
    if (stage === "share") {
      const source = z.object({ frame, task: z.string(), model: z.string(), protocol: z.enum(["ollama", "openai"]), port: z.number().int() }).parse(evidence);
      if (current && source.task !== current.task) throw new Error();
      before = source.frame;
      task = literal(source.task);
      details = [`127.0.0.1:${source.port}  ${source.protocol}  ${literal(source.model)}`, copy.share];
    } else if (stage === "approve") {
      const args = plan.parse(evidence).arguments;
      const [step] = args.actions;
      if (step.appId !== before?.appId || step.windowId !== before.windowId) throw new Error();
      requestId = args.requestId;
      action = literal(step);
      details = [copy.approve, action];
    } else {
      const proof = z.object({ before: frame, after: frame, plan }).parse(evidence);
      if (proof.plan.arguments.requestId !== requestId || literal(proof.plan.arguments.actions[0]) !== action
        || proof.before.data !== before?.data || proof.after.appId !== before.appId || proof.after.windowId !== before.windowId) throw new Error();
      before = proof.after;
      details = [copy.verify, action];
    }
    if (!before) throw new Error();
    const { data, width, height, appId, windowId } = before;
    checkPngFrame(data, width, height);
    const progress = current && current.total > 1 ? `${copy.task} ${current.number}/${current.total}    ` : "";
    const heading = [`Orbit    ${progress}${index}/3    ${copy.stage[stage]}    ${sessionId}`, `${copy.app} ${literal(appId)}   ${copy.window} ${literal(windowId)}`,
      `${copy.task} ${task}`, ...details, `${stage === "verify" ? copy.after : copy.before}   ${width} x ${height} ${copy.pixels}`];
    const lines = heading.flatMap(line => line.match(new RegExp(`.{1,${columns - 2}}`, "g")) ?? []);
    const room = rows - lines.length - 5;
    if (room < 10) throw new Error();
    const id = randomInt(1, 2147483647);
    const cells = Math.min(columns - 2, Math.max(1, Math.floor(room * 2 * width / height)));
    const imageRows = Math.max(1, Math.min(room, Math.round(cells * height / (2 * width))));
    const chunks = [clear, "\u001b[1;36m", lines.shift()!, "\u001b[0m\r\n", lines.join("\r\n"), "\r\n"];
    for (let i = 0; i < data.length; i += 4096) {
      const prefix = i ? "" : `a=T,f=100,C=1,i=${id},c=${cells},r=${imageRows},`;
      chunks.push(graphics(`${prefix}m=${+(i + 4096 < data.length)};${data.slice(i, i + 4096)}`));
    }
    const code = String(randomInt(1000, 10000));
    return { screen: chunks.join(""), ack: graphics(`i=${id};OK`), cleanup: remove(id), requestId,
      prompt: `\u001b[${rows - 2};1H${copy.prompt(code, stage)}`, code,
      reply: JSON.stringify({ stage, nonce, accept: true }) + "\n" };
  };
}

export function decision(view: ReturnType<ReturnType<typeof reviewer>>, show: (text: string) => void) {
  let remaining = view.ack;
  let ready = false;
  return (chunk: string) => {
    if (!chunk || !remaining.startsWith(chunk)) throw new Error();
    remaining = remaining.slice(chunk.length);
    if (remaining) return false;
    if (ready) return true;
    ready = true;
    remaining = view.code;
    show(view.prompt);
    return false;
  };
}

async function main(locale: keyof typeof reviewText) {
  const { stdin, stdout, env } = process;
  const copy = reviewText[locale];
  const sequence = Bun.argv[2] === "--sequence";
  const file = Bun.argv[sequence ? 3 : 2];
  if (!file || Bun.argv.length !== (sequence ? 4 : 3) || !stdin.isTTY || !stdout.isTTY
    || env.TERM !== "xterm-kitty" || !env.KITTY_WINDOW_ID || env.TMUX) throw new Error();
  const sessionId = z.string().uuid().parse(env.ORBIT_SESSION_ID);
  const raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await Bun.file(file).arrayBuffer()));
  const request = sequence ? reviewSequence.parse(raw) : reviewRequest.parse(raw);
  const { tasks, ...settings } = "tasks" in request ? request : { ...request, tasks: [request.task] };
  const lines = tasks.map((task, i) => JSON.stringify(i ? { task } : { ...settings, task, count: sequence ? tasks.length : undefined }) + "\n");
  let completed = 0;
  const startReview = () => reviewer(sessionId, { number: completed + 1, total: tasks.length, task: tasks[completed]! }, locale);
  let review = startReview();
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "review-local.ts"), ...(sequence ? ["--stream"] : [])],
    { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  let cleanup = "", verified = false;
  const show = (text: string) => { stdout.write(text); };
  let partialAck: ReturnType<typeof setTimeout> | undefined;
  const finish = () => {
    clearTimeout(partialAck);
    stdin.pause();
    stdin.setRawMode(false);
    show(cleanup + "\u001b[?25h\u001b[?1049l");
    if (child.exitCode === null) child.kill();
  };
  const stop = () => {
    finish();
    console.error(copy.canceled(completed, tasks.length));
    process.exit(1);
  };
  for (const signal of ["SIGTERM", "SIGHUP", "SIGINT", "SIGWINCH"] as const) process.once(signal, stop);
  stdin.once("end", stop);
  const deadline = setTimeout(stop, 122000);
  try {
    stdin.setRawMode(true);
    show("\u001b[?1049h\u001b[?25l" + clear + copy.waiting);
    let accept: ((data: string) => boolean) | undefined;
    let reply = "", requestId = "";
    stdin.on("data", (chunk: Buffer) => {
      try {
        if (!accept) return stop();
        if (!accept(chunk.toString("latin1"))) return;
        accept = undefined;
        show(cleanup + clear + copy.pending);
        cleanup = "";
        child.stdin.write(reply);
        void Promise.resolve(child.stdin.flush()).catch(stop);
      } catch { stop(); }
    });
    child.stdin.write(lines[0]!);
    await child.stdin.flush();
    let buffer = "", count = 0;
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      if (!buffer.endsWith("\n")) continue;
      if (accept || verified) throw new Error();
      const message = JSON.parse(buffer);
      buffer = "";
      if (count === 3) {
        if (message.stage !== "verified" || message.requestId !== requestId) throw new Error();
        completed++;
        verified = completed === tasks.length;
        if (!verified) {
          review = startReview();
          count = 0;
          requestId = "";
          child.stdin.write(lines[completed]!);
          await child.stdin.flush();
        }
        continue;
      }
      const view = review(message, stdout.columns, stdout.rows);
      count++;
      cleanup = view.cleanup;
      reply = view.reply;
      requestId = view.requestId;
      // Kitty replies begin with Esc. Bound the ambiguity of a lone key or truncated reply,
      // without imposing an inter-key deadline on the human confirmation code.
      let waiting = true;
      const parse = decision(view, prompt => { waiting = false; show(prompt); });
      accept = data => {
        clearTimeout(partialAck);
        const confirmed = parse(data);
        if (waiting) partialAck = setTimeout(stop, 75);
        return confirmed;
      };
      show(view.screen);
    }
    if (await child.exited !== 0 || !verified || buffer) throw new Error();
  } finally { clearTimeout(deadline); finish(); }
}

if (import.meta.main) {
  const locale = commandLanguage();
  try { await main(locale); console.log(reviewText[locale].confirmed); }
  catch { console.error(reviewText[locale].incomplete); process.exitCode = 1; }
}
