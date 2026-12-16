import { z } from "zod";

export const nativeId = z.string().regex(/^[a-f0-9]{32}$/);
const nativeTarget = { appId: nativeId, windowId: nativeId };
const nativeCoordinate = z.number().min(0).max(32768);
export const orbitSnapshotShape = {
  refs: z.boolean().optional().describe("Retain snapshot-scoped accessibility handles; requires an explicit window and text or both."),
  skeleton: z.boolean().optional().describe("Return bounded containers with child counts, then inspect one with root."),
  root: z.string().regex(/^@[0-9a-f]{32}:e[0-9]{1,3}$/).optional().describe("Observe the retained subtree for this exact snapshot ref; stale or foreign refs are refused."),
};
export const orbitActionSchema = z.union([
  z.object({ type: z.literal("windows"), appId: nativeId }).strict(),
  z.object({ type: z.literal("close-application"), appId: nativeId }).strict(),
  z.object({ type: z.literal("close-window"), ...nativeTarget }).strict(),
  z.object({ type: z.enum(["cursor", "move"]), ...nativeTarget, x: nativeCoordinate, y: nativeCoordinate }).strict(),
  z.object({ type: z.literal("click"), ...nativeTarget, x: nativeCoordinate, y: nativeCoordinate,
    button: z.enum(["left", "middle", "right"]).optional() }).strict(),
  z.object({ type: z.literal("ref-click"), ...nativeTarget, ref: z.string().regex(/^@[0-9a-f]{32}:e[0-9]{1,3}$/),
    button: z.enum(["left", "middle", "right"]).optional() }).strict(),
  z.object({ type: z.literal("invoke-ref"), ...nativeTarget, ref: z.string().regex(/^@[0-9a-f]{32}:e[0-9]{1,3}$/),
    index: z.number().int().min(0).max(31).optional() }).strict(),
  z.object({ type: z.literal("edit-ref"), ...nativeTarget, ref: z.string().regex(/^@[0-9a-f]{32}:e[0-9]{1,3}$/),
    text: z.string().refine(value => !value.includes("\0") && Buffer.byteLength(value, "utf8") <= 16000
      && Buffer.from(value, "utf8").toString("utf8") === value, "Semantic text requires 0 to 16000 UTF-8 bytes without NUL") }).strict(),
  z.object({ type: z.literal("value-ref"), ...nativeTarget, ref: z.string().regex(/^@[0-9a-f]{32}:e[0-9]{1,3}$/),
    value: z.number().finite() }).strict(),
  z.object({ type: z.literal("scroll"), ...nativeTarget, x: nativeCoordinate, y: nativeCoordinate,
    dy: z.number().int().min(-1000).max(1000).refine(value => value !== 0) }).strict(),
  z.object({ type: z.enum(["mouse-down", "mouse-up"]), ...nativeTarget, x: nativeCoordinate, y: nativeCoordinate,
    button: z.enum(["left", "middle", "right"]).optional() }).strict(),
  z.object({ type: z.literal("drag"), ...nativeTarget, x: nativeCoordinate, y: nativeCoordinate,
    toX: nativeCoordinate, toY: nativeCoordinate, button: z.enum(["left", "middle", "right"]).optional() }).strict(),
  z.object({ type: z.literal("text"), ...nativeTarget, text: z.string().min(1).max(16000) }).strict(),
  z.object({ type: z.literal("key"), ...nativeTarget, key: z.string().regex(/^[A-Za-z0-9_+.-]{1,80}$/) }).strict(),
  z.object({ type: z.literal("state"), ...nativeTarget }).strict(),

]);

const nativeBatchAction = z.union([
  z.object({ type: z.literal("move"), ...nativeTarget, x: nativeCoordinate, y: nativeCoordinate }).strict(),
  z.object({ type: z.literal("click"), ...nativeTarget, x: nativeCoordinate, y: nativeCoordinate,
    button: z.enum(["left", "middle", "right"]).optional() }).strict(),
  z.object({ type: z.literal("scroll"), ...nativeTarget, x: nativeCoordinate, y: nativeCoordinate,
    dy: z.number().int().min(-1000).max(1000).refine(value => value !== 0) }).strict(),
  z.object({ type: z.literal("text"), ...nativeTarget, text: z.string().min(1).max(16000) }).strict(),
  z.object({ type: z.literal("key"), ...nativeTarget, key: z.string().regex(/^[A-Za-z0-9_+.-]{1,80}$/) }).strict(),
]);
export const orbitBatchShape = {
  actions: z.array(nativeBatchAction).min(1).max(16).optional().describe("Instead of action: up to 16 move, click, scroll, text or key actions on ONE window, run in order. Each passes the same lease, policy and target checks as a single action. The first failure stops the list and later actions report not-attempted; uncertain means delivery may have happened, so inspect and never resend it. Returns one receipt per action."),
  capture: z.object({ format: z.enum(["image", "text", "both"]).optional(), timeoutMs: z.number().int().min(100).max(3000).optional(),
    quietMs: z.number().int().min(20).max(1000).optional() }).strict()
    .refine(options => options.format !== "text" || options.quietMs === undefined, "Text capture does not accept pixel-settle options")
    .optional().describe("Return post-action readback in this call: image (default) captures a bounded settled screenshot; both also includes the accessibility tree. Text requests a point-in-time untrusted tree with no image baseline or pixel settling, falling back to one image observation if the tree is unavailable. Text rejects quietMs; all modes reject graceMs. timeoutMs defaults to 1500 (100 to 3000). Image/both quietMs defaults to 100. Readback and input acknowledgements do not prove application acceptance. A replay returns receipts and metadata marked expired, with no image or tree; no actions or observations are repeated."),
};

// Result/error delivery sampling only. Not cancellation or an atomic off/on fence.
// Observe may already refresh capture/cursor state. session.act (even windows/state
// or embedded readback) and all other mutation receipts are intentionally excluded.
const readDeliveryMethods = new Set([
  "session.observe", "session.presence", "session.list", "session.journal",
  "applications.list", "diagnostics.report", "native.monitors", "native.candidates",
]);
export function isReadDeliveryMethod(method: string): boolean { return readDeliveryMethods.has(method); }
