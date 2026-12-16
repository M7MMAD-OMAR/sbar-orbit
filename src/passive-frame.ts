import { z } from "zod";
import { nativeId } from "./mcp-contract";

const surfaceSize = z.number().positive().max(32768);
const size = surfaceSize.int();
const watchFrame = z.object({ appId: nativeId, windowId: nativeId, image: z.string().min(1),
  mimeType: z.literal("image/png"), width: size, height: size, surfaceWidth: surfaceSize, surfaceHeight: surfaceSize,
  observation: z.object({ mode: z.literal("passive-v1"), cursorRefresh: z.literal("omitted") }),
  expired: z.literal(false).optional(), capturedAt: z.number().int().positive() }).strip();

// Only pass whitelisted metadata to renderers. Consumers check PNG framing before delivery.
export function passiveFrame(result: unknown, target: { appId: string; windowId: string }, started: number) {
  const frame = watchFrame.parse(result);
  if (frame.appId !== target.appId || frame.windowId !== target.windowId
      || frame.capturedAt < started || frame.capturedAt > Date.now()) throw new Error("Wrong capture");
  return frame;
}
