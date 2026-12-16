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

/** One host-owned decision. Never resend after a failed readback: input may have arrived. */
export async function beginComputerTurn(client: Client, target: z.input<typeof targetSchema>, signal: AbortSignal) {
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
    // Trusted local worker supplies PNGs. Cross-check IHDR without decoding the full frame.
    const header = Buffer.from(image.data.slice(0, 32), "base64");
    const end = Buffer.from(image.data.slice(-20), "base64").subarray(-12);
    if (image.data.length < 76 || image.data.length % 4 !== 0 || end.toString("hex") !== "0000000049454e44ae426082")
      throw new Error("Incomplete PNG frame");
    if (header.length !== 24 || header.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452"
        || header.readUInt32BE(16) !== m.width || header.readUInt32BE(20) !== m.height)
      throw new Error("Image dimensions disagree with capture");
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
    if (await approve(structuredClone(plan)) !== true) throw new Error("Plan not approved");
    if (plan.name === "orbit_observe") return send(plan);
    const current = await send(observe);
    if (current.data !== frame.data) throw new Error("Frame changed before dispatch");
    return send(plan);
  }
  return Object.freeze({ requestId, frame, execute, signal, discard() { used = true; } });
}
