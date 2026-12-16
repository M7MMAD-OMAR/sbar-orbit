import { z } from "zod";
import type { ConversationUsage } from "./conversation-usage";
import { OrbitError } from "./errors";
import { call } from "./ipc";
import { localVisionTurn } from "./local-vision";
import { nativeId } from "./mcp-contract";
import { renderObservation } from "./observation-output";
import { passiveFrame } from "./passive-frame";
import { serviceSocketPath } from "./service";

const input = z.object({ sessionId: z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i),
  appId: nativeId, windowId: nativeId, port: z.number().int().min(1).max(65535),
  model: z.string().trim().min(1).max(256), task: z.string().trim().min(1).max(8192),
  timeoutMs: z.number().int().min(1).max(120000).optional() }).strict();

// Only called after explicit --share-window. No action or file output capability.
export async function guideWindow(document: unknown, usage: ConversationUsage) {
  const parsed = input.safeParse(document);
  if (!parsed.success) throw new OrbitError("INVALID_REQUEST",
    "Expected sessionId, appId, windowId, port, model, task and optional timeoutMs");
  const { sessionId, appId, windowId, ...options } = parsed.data;
  const socket = process.env.ORBIT_SOCKET ?? serviceSocketPath();
  const target = { appId, windowId };
  const client: Parameters<typeof localVisionTurn>[0] = { async callTool(plan) {
    if (plan.name !== "orbit_observe") throw new Error("Guidance is read only");
    await usage.assertEnabled();
    const started = Date.now();
    const frame = await call(socket, "session.observe", { sessionId, ...target, watch: true });
    await usage.assertEnabled();
    return renderObservation(passiveFrame(frame, target, started));
  } };
  try {
    const hint = await localVisionTurn(client, target, new AbortController().signal, options, async () => {
      await usage.assertEnabled();
      return true;
    }, { mode: "guide" });
    if (hint.mode !== "guide") throw new Error("Expected a hint");
    const { width, height, capturedAt } = hint.frame;
    return { ...target, width, height, capturedAt, point: hint.point };
  } catch (error) {
    await usage.assertEnabled();
    if (error instanceof OrbitError && error.code === "PAUSED")
      throw new OrbitError("PAUSED", "Guidance requires an active session and a fresh capture");
    if (error instanceof OrbitError && (error.code === "SESSION_NOT_OWNED" || error.code === "POLICY_DENIED"))
      throw new OrbitError(error.code, "Orbit did not authorize observation of this window");
    throw new OrbitError("INVALID_REQUEST", "Guidance failed. Check the bound window, local vision server and point response.");
  }
}
