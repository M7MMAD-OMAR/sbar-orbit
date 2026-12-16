import { checkPngFrame } from "./png-frame";
import { z } from "zod";
import { nativeId } from "./mcp-contract";
import { planComputerCall } from "./model-actions";

type Plan = ReturnType<typeof planComputerCall>;
type Client = { callTool(plan: Plan): Promise<unknown> };
const targetSchema = z.object({ appId: nativeId, windowId: nativeId }).strict();
const dimension = z.number().int().positive().max(32768);
const metadata = targetSchema.extend({ width: dimension, height: dimension,
  surfaceWidth: dimension, surfaceHeight: dimension, capturedAt: z.number().int().positive(),
  expired: z.literal(false).optional(), mimeType: z.literal("image/png") }).strip();
const response = z.object({ isError: z.literal(false).optional(), structuredContent: z.record(z.string(), z.unknown()),
  content: z.array(z.union([z.object({ type: z.literal("text") }),
    z.object({ type: z.literal("image"), mimeType: z.literal("image/png"), data: z.string().min(1) })])) });
const report = z.object({ ok: z.literal(true), completed: z.number().int(), captureError: z.never().optional(),
  receipts: z.array(z.object({ index: z.number().int(), type: z.string(), status: z.literal("ok") })) });

type Frame = Readonly<z.output<typeof metadata> & { data: string }>;
type Verify = (evidence: { before: Frame; after: Frame; plan: Extract<Plan, { name: "orbit_act" }> },
  signal: AbortSignal) => Promise<boolean>;

export async function decision(signal: AbortSignal, ask: () => Promise<boolean>) {
  signal.throwIfAborted();
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try { return await Promise.race([cancelled.promise, Promise.resolve().then(() => {
    signal.throwIfAborted();
    return ask();
  })]); } finally { signal.removeEventListener("abort", abort); }
}

/** One host-owned decision. Never resend after a failed readback: input may have arrived. */
export function beginComputerTurn(client: Client, target: z.input<typeof targetSchema>, signal: AbortSignal) {
  return createTurn(client, target, signal);
}

/** Require an independent host verdict on exactly one input before returning any result. */
export async function beginVerifiedTurn(client: Client, target: z.input<typeof targetSchema>, signal: AbortSignal, verify: Verify) {
  if (typeof verify !== "function") throw new Error("Missing host verifier");
  return createTurn(client, target, signal, verify);
}

async function createTurn(client: Client, target: z.input<typeof targetSchema>, signal: AbortSignal, verify?: Verify) {
  const scope = targetSchema.parse(target);
  const observe = { name: "orbit_observe", arguments: { ...scope, mode: "image" } } as const;
  async function send(plan: Plan) {
    signal.throwIfAborted();
    const start = Date.now();
    const raw = await client.callTool(plan);
    signal.throwIfAborted();
    const parsed = response.safeParse(raw);
    if (!parsed.success) throw new Error("Missing or failed Orbit response");
    const { structuredContent: body, content } = parsed.data;
    if (plan.name === "orbit_act") {
      const { actions } = plan.arguments;
      const result = report.safeParse(body);
      if (!result.success || result.data.completed !== actions.length || result.data.receipts.length !== actions.length
          || result.data.receipts.some((r, i) => r.index !== i || r.type !== actions[i]?.type))
        throw new Error("Incomplete action receipts");
    }
    const meta = metadata.safeParse(plan.name === "orbit_act" ? body.capture : body);
    const images = content.filter(block => block.type === "image");
    const image = images[0];
    if (!meta.success || images.length !== 1 || !image) throw new Error("Missing frame");
    const m = meta.data;
    if (m.appId !== scope.appId || m.windowId !== scope.windowId || m.width !== m.surfaceWidth
        || m.height !== m.surfaceHeight || m.capturedAt < start || m.capturedAt > Date.now())
      throw new Error("Wrong target, scale or capture time");
    checkPngFrame(image.data, m.width, m.height);
    return Object.freeze({ ...m, data: image.data });
  }

  const frame = await send(observe);
  const requestId = crypto.randomUUID();
  let used = false;
  async function execute(payload: unknown, approve: (plan: Plan) => Promise<boolean>) {
    if (used) throw new Error("Turn consumed");
    used = true;
    signal.throwIfAborted();
    const plan = planComputerCall({ ...scope, width: frame.width, height: frame.height, requestId }, payload);
    if (verify && (plan.name !== "orbit_act" || plan.arguments.actions.length !== 1))
      throw new Error("Verification requires exactly one action");
    if (await decision(signal, () => approve(structuredClone(plan))) !== true) throw new Error("Plan not approved");
    if (plan.name === "orbit_observe") return send(plan);
    const current = await send(observe);
    if (current.data !== frame.data) throw new Error("Frame changed before dispatch");
    const evidencePlan = verify && structuredClone(plan);
    const after = await send(plan);
    if (verify && evidencePlan) {
      const verified = await decision(signal, () => verify({ before: frame, after, plan: evidencePlan }, signal));
      signal.throwIfAborted();
      if (verified !== true) throw new Error("Postcondition unconfirmed after input; do not retry");
    }
    return after;
  }
  return Object.freeze({ requestId, frame, execute, signal, discard() { used = true; } });
}
