import { z } from "zod";
import { writeCliOutput } from "./cli-output";
import type { ConversationUsage } from "./conversation-usage";
import { OrbitError } from "./errors";
import { call } from "./ipc";
import { localProtocol, localVisionTurn } from "./local-vision";
import { nativeId } from "./mcp-contract";
import { renderObservation } from "./observation-output";
import { passiveFrame } from "./passive-frame";
import { serviceSocketPath } from "./service";

const input = z.object({ sessionId: z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i),
  protocol: localProtocol, appId: nativeId, windowId: nativeId, port: z.number().int().min(1).max(65535),
  model: z.string().trim().min(1).max(256), task: z.string().trim().min(1).max(8192),
  timeoutMs: z.number().int().min(1).max(120000).optional() }).strict();

// Requires explicit --share-window or --share-stream. No action or file output capability.
export async function guideWindow(document: unknown, usage: ConversationUsage) {
  const parsed = input.safeParse(document);
  if (!parsed.success) throw new OrbitError("INVALID_REQUEST",
    "Expected sessionId, appId, windowId, port, model, task and optional timeoutMs");
  const { sessionId, appId, windowId, ...options } = parsed.data;
  const socket = process.env.ORBIT_SOCKET ?? serviceSocketPath();
  const target = { appId, windowId };
  const watch = { sessionId, ...target, watch: true };
  let generation: string | undefined;
  const client: Parameters<typeof localVisionTurn>[0] = { async callTool(plan) {
    if (plan.name !== "orbit_observe") throw new Error("Guidance is read only");
    await usage.assertEnabled();
    const started = Date.now();
    const frame = await call(socket, "session.observe", { ...watch, guidance: true });
    await usage.assertEnabled();
    generation = z.object({ guidanceGeneration: z.string().uuid() }).parse(frame).guidanceGeneration;
    return renderObservation(passiveFrame(frame, target, started));
  } };
  const confirm = async (generation: string, signal: AbortSignal) => {
    const status = await call(socket, "session.observe", { ...watch, guidance: generation },
      AbortSignal.any([signal, AbortSignal.timeout(1500)]));
    z.object({ activeGeneration: z.literal(generation) }).strict().parse(status);
  };
  try {
    const hint = await usage.whileEnabled(async allowed => {
      const interrupted = new AbortController();
      const signal = AbortSignal.any([allowed, interrupted.signal]);
      let timer: ReturnType<typeof setTimeout> | undefined, pending: Promise<void> | undefined;
      let done = false;
      // Schedule only after sharing approval. Keep usage checks independent of slow IPC.
      const monitor = (epoch: string) => {
        timer = setTimeout(() => {
          pending = confirm(epoch, signal).then(() => {
            if (!done && !signal.aborted) monitor(epoch);
          }, error => interrupted.abort(error));
        }, 75);
      };
      try {
        return await localVisionTurn(client, target, signal, options, async () => {
          await usage.assertEnabled();
          if (!generation || done || signal.aborted) return false;
          monitor(generation);
          return true;
        }, { mode: "guide" });
      } finally {
        done = true;
        clearTimeout(timer);
        await pending;
        interrupted.signal.throwIfAborted();
      }
    });
    if (hint.mode !== "guide" || !generation) throw new Error("Expected a bound hint");
    const epoch = generation;
    await usage.whileEnabled(signal => confirm(epoch, signal));
    await usage.assertEnabled();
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

// Each line authorizes one fresh image, never an autonomous capture loop.
export async function guideStream(usage: ConversationUsage) {
  const first = input.extend({ count: z.number().int().min(1).max(64) });
  const next = z.object({ task: input.shape.task }).strict();
  const invalid = () => new OrbitError("INVALID_REQUEST", "Expected a bounded guide stream with one JSON request per line");
  const line = new Uint8Array(65536);
  let used = 0, remaining = 0;
  let fixed: z.infer<typeof input> | undefined;
  const reader = Bun.stdin.stream().getReader();
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) throw invalid();
      let offset = 0;
      while (offset < part.value.length) {
        const end = part.value.indexOf(10, offset);
        const bytes = part.value.subarray(offset, end < 0 ? undefined : end);
        if (bytes.length > line.length - used) throw invalid();
        line.set(bytes, used);
        used += bytes.length;
        if (end < 0) break;
        offset = end + 1;
        let request: unknown;
        try { request = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line.subarray(0, used))); }
        catch { throw invalid(); }
        used = 0;
        if (!fixed) {
          const header = first.safeParse(request);
          if (!header.success) throw invalid();
          const { count, ...config } = header.data;
          remaining = count;
          fixed = config;
        } else {
          const parsed = next.safeParse(request);
          if (!parsed.success) throw invalid();
          fixed.task = parsed.data.task;
        }
        const result = await guideWindow(fixed, usage);
        await usage.assertEnabled();
        await writeCliOutput({ ok: true, result });
        if (--remaining === 0) return;
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
