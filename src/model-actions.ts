import { z } from "zod";
import { nativeId, orbitBatchShape } from "./mcp-contract";

const dimension = z.number().int().positive().max(32768);
const context = z.object({
  appId: nativeId, windowId: nativeId, width: dimension, height: dimension,
  requestId: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
}).strict();
const pixel = z.number().int().nonnegative().max(32767);
const point = { x: pixel, y: pixel };
const coordinate = z.tuple([pixel, pixel]);
const text = z.string().min(1).max(16000).refine(value => !value.includes("\0")
  && Buffer.byteLength(value) <= 16000 && Buffer.from(value).toString() === value);
const openAI = z.discriminatedUnion("type", [
  z.object({ type: z.literal("move"), ...point }).strict(),
  z.object({ type: z.literal("click"), ...point, button: z.enum(["left", "middle", "right"]) }).strict(),
  z.object({ type: z.literal("type"), text }).strict(),
  z.object({ type: z.literal("screenshot") }).strict(),
]);
const anthropic = z.discriminatedUnion("action", [
  z.object({ action: z.literal("mouse_move"), coordinate }).strict(),
  z.object({ action: z.enum(["left_click", "middle_click", "right_click"]), coordinate }).strict(),
  z.object({ action: z.literal("type"), text }).strict(),
  z.object({ action: z.literal("screenshot") }).strict(),
]);
const inputs = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("openai"), actions: z.array(openAI).min(1).max(16) }).strict(),
  z.object({ provider: z.literal("anthropic"), input: anthropic }).strict(),
]);

function translate(input: z.infer<typeof anthropic>): z.infer<typeof openAI> {
  if (input.action === "type") return { type: "type", text: input.text };
  if (input.action === "screenshot") return { type: "screenshot" };
  const [x, y] = input.coordinate;
  if (input.action === "mouse_move") return { type: "move", x, y };
  const button = { left_click: "left", middle_click: "middle", right_click: "right" } as const;
  return { type: "click", x, y, button: button[input.action] };
}

/** Compile only. The trusted host checks provider safety gates and approves the exact plan before dispatch. */
export function planComputerCall(host: z.input<typeof context>, payload: unknown) {
  const { width, height, requestId, ...target } = context.parse(host);
  const parsed = inputs.safeParse(payload);
  if (!parsed.success) throw new Error("Unsupported computer input");
  const data = parsed.data;
  const steps = data.provider === "openai" ? data.actions : [translate(data.input)];
  if (steps.length === 1 && steps[0]?.type === "screenshot")
    return { name: "orbit_observe", arguments: { ...target, mode: "image" } } as const;
  const actions = steps.map(step => {
    if (step.type === "screenshot") throw new Error("A screenshot requires a separate turn");
    if (step.type === "type") return { ...target, type: "text", text: step.text };
    if (step.x >= width || step.y >= height) throw new Error("Point outside the acknowledged window");
    return { ...target, ...step };
  });
  const batch = orbitBatchShape.actions.unwrap().parse(actions);
  const args = { requestId, actions: batch, capture: { format: "image" } } as const;
  // Leave room for session binding and the broker envelope under the 64 KiB RPC limit.
  if (Buffer.byteLength(JSON.stringify(args)) > 60 * 1024) throw new Error("Computer input exceeds RPC budget");
  return { name: "orbit_act", arguments: args } as const;
}
