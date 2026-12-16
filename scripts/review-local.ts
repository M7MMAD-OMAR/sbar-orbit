/** Trusted host bridge. Only connect private pipes, never a model or shared console. */
import { isAbsolute, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { isCanonicalConversationId } from "../src/caller";
import { writeCliOutput } from "../src/cli-output";
import { ConversationUsage } from "../src/conversation-usage";
import { localVisionTurn } from "../src/local-vision";
import { nativeId } from "../src/mcp-contract";
import { stateDirectory } from "../src/service";
import { validSessionBinding } from "../src/session-mcp";

const input = z.object({ appId: nativeId, windowId: nativeId, port: z.number().int().min(1).max(65535),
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
  if (process.argv.length !== 2 || process.stdin.isTTY || process.stdout.isTTY || process.env.ORBIT_WATCH_WINDOW !== undefined
      || !sessionId || !validSessionBinding(sessionId) || !thread || !isCanonicalConversationId(thread)
      || !socket || !isAbsolute(socket) || !store || !isAbsolute(store)) throw new Error();
  const usageDir = root ?? join(stateDirectory(), "usage");
  if (!isAbsolute(usageDir)) throw new Error();
  const usage = new ConversationUsage(thread, usageDir);
  const client = new Client({ name: "orbit-review", version: "1" });
  const lines = documents();
  return usage.whileEnabled(async signal => {
    const aborted = Promise.withResolvers<never>();
    const cancel = () => aborted.reject(new Error());
    signal.addEventListener("abort", cancel, { once: true });
    async function review(stage: "share" | "approve" | "verify", evidence: unknown) {
      await usage.assertEnabled();
      signal.throwIfAborted();
      const nonce = crypto.randomUUID();
      await writeCliOutput({ stage, nonce, sessionId, evidence });
      const reply = z.object({ stage: z.literal(stage), nonce: z.literal(nonce), accept: z.literal(true) }).strict();
      const ok = reply.safeParse((await lines.next()).value).success;
      await usage.assertEnabled();
      signal.throwIfAborted();
      return ok;
    }
    const execute = async () => {
      const { appId, windowId, ...config } = input.parse((await lines.next()).value);
      signal.throwIfAborted();
      await client.connect(new StdioClientTransport({ command: process.execPath,
        args: [join(import.meta.dir, "../src/session-mcp.ts")], stderr: "ignore",
        env: { ORBIT_CONVERSATION_ID: thread, ORBIT_SESSION_ID: sessionId, ORBIT_SOCKET: socket,
          ORBIT_USAGE_DIR: usageDir } }));
      const result = await localVisionTurn(client, { appId, windowId }, signal, config,
        async source => review("share", source), { mode: "act", store,
          approve: async plan => review("approve", plan),
          verify: async evidence => review("verify", evidence) });
      await usage.assertEnabled();
      if (result.mode !== "act") throw new Error();
      return { stage: "verified", requestId: result.requestId };
    };
    const result = await Promise.race([aborted.promise, execute()]).finally(async () => {
      signal.removeEventListener("abort", cancel);
      await client.close();
    });
    await usage.assertEnabled();
    return result;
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
