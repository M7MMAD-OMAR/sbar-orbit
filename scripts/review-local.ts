/** Trusted host bridge. Only connect private pipes, never a model or shared console. */
import { isAbsolute, join } from "node:path";
import { call } from "../src/ipc";
import { renderAct, renderObservation } from "../src/observation-output";
import { passiveFrame } from "../src/passive-frame";
import { z } from "zod";
import { configureCaller, isCanonicalConversationId } from "../src/caller";
import { writeCliOutput } from "../src/cli-output";
import { ConversationUsage } from "../src/conversation-usage";
import { localProtocol, localVisionTurn } from "../src/local-vision";
import { nativeId } from "../src/mcp-contract";
import { stateDirectory } from "../src/service";
import { validSessionBinding } from "../src/session-mcp";

const input = z.object({ protocol: localProtocol, appId: nativeId, windowId: nativeId, port: z.number().int().min(1).max(65535),
  model: z.string().trim().min(1).max(256), task: z.string().trim().min(1).max(8192) }).strict();

async function* documents() {
  const buffer = new Uint8Array(65536);
  let used = 0;
  for await (const chunk of Bun.stdin.stream()) {
    for (const byte of chunk) {
      if (byte === 10) {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, used));
        used = 0;
        yield JSON.parse(text) as unknown;
      } else {
        if (used === buffer.length) throw new Error();
        buffer[used++] = byte;
      }
    }
  }
  throw new Error();
}

async function run() {
  const { ORBIT_CONVERSATION_ID: thread, ORBIT_SESSION_ID: sessionId, ORBIT_SOCKET: socket,
    ORBIT_CLAIMS_DIR: store, ORBIT_USAGE_DIR: root } = process.env;
  const stream = process.argv.length === 3 && process.argv[2] === "--stream";
  if ((!stream && process.argv.length !== 2) || process.stdin.isTTY || process.stdout.isTTY || process.env.ORBIT_WATCH_WINDOW !== undefined
      || !sessionId || !validSessionBinding(sessionId) || !thread || !isCanonicalConversationId(thread)
      || !socket || !isAbsolute(socket) || !store || !isAbsolute(store)) throw new Error();
  const usageDir = root ?? join(stateDirectory(), "usage");
  if (!isAbsolute(usageDir)) throw new Error();
  const usage = new ConversationUsage(thread, usageDir);
  configureCaller({ kind: "adapter" });
  const lines = documents();
  return usage.whileEnabled(async allowed => {
    const interrupted = new AbortController();
    const signal = AbortSignal.any([allowed, interrupted.signal]);
    const aborted = Promise.withResolvers<never>();
    const cancel = () => aborted.reject(new Error());
    signal.addEventListener("abort", cancel, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const execute = async () => {
      const first = (await lines.next()).value;
      const { appId, windowId, count, ...config } = stream
        ? input.extend({ count: z.number().int().min(1).max(16) }).parse(first)
        : { ...input.parse(first), count: 1 };
      const target = { appId, windowId };
      const watch = { ...target, sessionId, watch: true };
      let epoch: string | undefined;
      let inputRevision: string | undefined;
      const confirm = async () => {
        if (!epoch) throw new Error();
        const result = await call(socket, "session.observe", { ...watch, guidance: epoch },
          AbortSignal.any([signal, AbortSignal.timeout(1500)]));
        z.object({ activeGeneration: z.literal(epoch) }).strict().parse(result);
      };
      const monitor = () => {
        if (!signal.aborted) timer = setTimeout(() => {
          confirm().then(monitor, error => interrupted.abort(error));
        }, 75);
      };
      const client: Parameters<typeof localVisionTurn>[0] = { async callTool(plan) {
        await usage.assertEnabled();
        signal.throwIfAborted();
        if (plan.name === "orbit_observe") {
          const started = Date.now();
          const frame = await call(socket, "session.observe", { ...watch, guidance: true }, signal);
          const current = z.object({ guidanceGeneration: z.string().uuid(), inputRevision: z.string().uuid() }).parse(frame);
          if (!epoch) { epoch = current.guidanceGeneration; inputRevision = current.inputRevision; monitor(); }
          else if (current.guidanceGeneration !== epoch) throw new Error();
          else if (inputRevision === undefined) inputRevision = current.inputRevision;
          else if (current.inputRevision !== inputRevision) throw new Error();
          return renderObservation(passiveFrame(frame, target, started));
        }
        if (!epoch) throw new Error();
        const { capture, ...batch } = plan.arguments;
        return renderAct(await call(socket, "session.act", { sessionId, ...batch,
          capture: { ...capture, reviewGeneration: epoch, inputRevision } }, signal));
      } };
      async function review(stage: "share" | "approve" | "verify", evidence: unknown) {
        await confirm();
        await usage.assertEnabled();
        signal.throwIfAborted();
        const nonce = crypto.randomUUID();
        await writeCliOutput({ stage, nonce, sessionId, evidence });
        const reply = z.object({ stage: z.literal(stage), nonce: z.literal(nonce), accept: z.literal(true) }).strict();
        const ok = reply.safeParse((await lines.next()).value).success;
        if (!ok) return false;
        await confirm();
        await usage.assertEnabled();
        signal.throwIfAborted();
        return ok;
      }
      for (let index = 0; index < count; index++) {
        if (index) {
          config.task = input.pick({ task: true }).parse((await lines.next()).value).task;
          await confirm();
          inputRevision = undefined;
        }
        const result = await localVisionTurn(client, target, signal, config,
          async source => review("share", source), { mode: "act", store,
            approve: async plan => review("approve", plan),
            verify: async evidence => review("verify", evidence) });
        await usage.assertEnabled();
        signal.throwIfAborted();
        if (result.mode !== "act") throw new Error();
        const receipt = { stage: "verified", requestId: result.requestId };
        if (index + 1 === count) return receipt;
        await writeCliOutput(receipt);
      }
      throw new Error();
    };
    try { return await Promise.race([aborted.promise, execute()]); }
    finally {
      signal.removeEventListener("abort", cancel);
      clearTimeout(timer);
      interrupted.abort();
    }
  });
}

// Total wall-clock bound includes blocked input, model, MCP and output backpressure.
const deadline = setTimeout(() => process.exit(1), 120000);
try {
  await writeCliOutput(await run());
  clearTimeout(deadline);
  process.exit(0);
} catch {
  console.error("Review incomplete. Input may have occurred. Inspect before retrying.");
  process.exit(1);
}
