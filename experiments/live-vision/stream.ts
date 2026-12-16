import { z } from "zod";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

const targetSchema = z.object({
  conversationId: z.string().min(1), sessionId: z.string().min(1), workspace: z.number().int().positive(),
  appId: z.string().min(1), windowId: z.string().min(1),
});
export type Target = z.infer<typeof targetSchema>;
const result = z.object({
  isError: z.literal(false).optional(),
  content: z.tuple([z.object({ type: z.literal("image"), mimeType: z.literal("image/png"),
    data: z.string().min(1).max(4_194_304).base64() }), z.object({ type: z.literal("text") })]),
  structuredContent: z.object({ appId: z.string(), windowId: z.string(), capturedAt: z.number().int(),
    width: z.number().int().positive().max(4096), height: z.number().int().positive().max(4096) }),
});

export type Source = {
  target: Target;
  // The host owns the lease and must revoke on off, pause, owner activity or target change.
  revoked: AbortSignal;
  observe: (args: Omit<Target, "workspace"> & { format: "image" }, signal: AbortSignal) => Promise<unknown>;
};
export type Decide = (png: string, signal: AbortSignal) => Promise<string>;
type Verdict = { label: string; sequence: number; ageMs: number };

// Requires an existing authorized connection. Never launch a broker or acquire a target.
export function orbit(client: Pick<Client, "callTool">, target: Target, revoked: AbortSignal): Source {
  return { target: Object.freeze(targetSchema.parse(target)), revoked,
    observe: (args, signal) => client.callTool({ name: "orbit_observe", arguments: args }, undefined, { signal }),
  };
}

// A transport can ignore cancellation. Stop waiting, but never start a retry on timeout.
async function bounded<T>(signal: AbortSignal, run: () => Promise<T>) {
  signal.throwIfAborted();
  const { promise, reject } = Promise.withResolvers<never>();
  const stop = () => reject(signal.reason);
  signal.addEventListener("abort", stop, { once: true });
  try { return await Promise.race([run(), promise]); }
  finally { signal.removeEventListener("abort", stop); }
}

// Bounded run. No input authority, file sink, retries or implicit target discovery.
export async function watch(source: Source, decide: Decide, publish: (v: Verdict) => void,
  samples = 12, maxAgeMs = 2500) {
  const { workspace: _, ...args } = targetSchema.parse(source.target);
  z.number().int().min(1).max(120).parse(samples);
  z.number().int().min(1).max(30000).parse(maxAgeMs);
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, source.revoked, AbortSignal.timeout(90000)]);
  const stats = { frames: 0, unchanged: 0, replaced: 0, started: 0, stale: 0, published: 0 };
  type Frame = { png: string; time: number; sequence: number };
  let pending: Frame | undefined, worker: Promise<void> | undefined;
  let lastDigest = "", lastTime = 0, revision = 0;
  async function consume() {
    while (pending) {
      signal.throwIfAborted();
      const frame = pending;
      pending = undefined;
      if (Date.now() - frame.time > maxAgeMs) { stats.stale++; continue; }
      stats.started++;
      const request = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
      const label = await bounded(request, () => decide(frame.png, request));
      request.throwIfAborted();
      const ageMs = Date.now() - frame.time;
      if (frame.sequence !== revision || ageMs < 0 || ageMs > maxAgeMs) { stats.stale++; continue; }
      publish({ label, sequence: revision, ageMs });
      stats.published++;
    }
    // Release synchronously with the empty check: no queued microtask can strand a frame.
    worker = undefined;
  }
  try {
    for (let i = 0; i < samples; i++) {
      signal.throwIfAborted();
      const capture = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
      const parsed = result.safeParse(await bounded(capture, () => source.observe({ ...args, format: "image" }, capture)));
      capture.throwIfAborted();
      if (!parsed.success) throw new Error("Invalid observation");
      const { structuredContent: meta, content: [image] } = parsed.data;
      const now = Date.now();
      if (meta.appId !== args.appId || meta.windowId !== args.windowId || meta.capturedAt < lastTime ||
          meta.capturedAt > now || now - meta.capturedAt > maxAgeMs) throw new Error("Untrusted frame");
      lastTime = meta.capturedAt;
      const bytes = Buffer.from(image.data, "base64");
      if (bytes.length < 33 || bytes.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452" ||
          bytes.readUInt32BE(16) !== meta.width || bytes.readUInt32BE(20) !== meta.height) throw new Error("Invalid PNG");
      const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
      stats.frames++;
      if (digest === lastDigest) stats.unchanged++;
      else {
        lastDigest = digest;
        if (pending) stats.replaced++;
        pending = { png: image.data, time: lastTime, sequence: ++revision };
        if (!worker) worker = Promise.resolve().then(consume).catch(() => controller.abort(new Error("Decision failed")));
      }
      if (i + 1 < samples) await Bun.sleep(250);
    }
    await worker;
    signal.throwIfAborted();
    return stats;
  } finally {
    pending = undefined;
    controller.abort();
    await worker;
  }
}
