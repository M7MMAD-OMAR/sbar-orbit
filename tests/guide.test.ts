import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationUsage } from "../src/conversation-usage";
const target = { appId: "a".repeat(32), windowId: "b".repeat(32) };
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const guidanceGeneration = crypto.randomUUID();
const frame = () => ({ ...target, guidanceGeneration, mimeType: "image/png", image: png, width: 1, height: 1, surfaceWidth: 1, surfaceHeight: 1, capturedAt: Date.now() });

test("guide launcher binds one read, requires consent and honors off before and after sharing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orbit-guide-"));
  const socket = join(dir, "broker.sock"), sessionId = crypto.randomUUID();
  const usage = new ConversationUsage("guide-test", dir);
  const calls: unknown[] = [];
  const requests: string[] = [];
  let disable: "read" | "share" | undefined;
  let override: Record<string, unknown> = {};
  let denial: string | undefined;
  const broker = Bun.serve({ unix: socket, async fetch(req) {
    const call = await req.json();
    calls.push(call);
    if (call.params.guidance === guidanceGeneration)
      return Response.json({ ok: true, result: { activeGeneration: guidanceGeneration, ...override } });
    if (denial) return Response.json({ ok: false, error: { code: denial, message: "private detail" } });
    if (disable === "read") await usage.set("off");
    return Response.json({ ok: true, result: { ...frame(), observation: { mode: "passive-v1", cursorRefresh: "omitted" }, ...override } });
  } });
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    requests.push(await req.text());
    if (new URL(req.url).pathname === "/api/chat") return Response.json({ model: "local", done: true, done_reason: "stop",
      message: { role: "assistant", content: JSON.stringify({ x: 0, y: 0 }) } });
    if (disable === "share") await usage.set("off");
    return Response.json({ object: "chat.completion", id: "demo", choices: [{ index: 0, finish_reason: "stop",
      message: { role: "assistant", content: JSON.stringify({ x: 0, y: 0 }) } }] });
  } });
  const doc = { sessionId, ...target, port: model.port, task: "Locate Save", model: "local" };
  const args = ["guide", "--share-window", "-"];
  async function run(argv = args, body: unknown = doc, thread = "guide-test") {
    const proc = Bun.spawn(["bin/sbar-orbit", ...argv], { env: { PATH: process.env.PATH, HOME: dir,
      ORBIT_USAGE_DIR: dir, ORBIT_SOCKET: socket, ORBIT_CONVERSATION_ID: thread },
      stdin: new Blob([JSON.stringify(body)]), stdout: "pipe", stderr: "pipe" });
    const [code, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { code, out, err };
  }
  try {
    for (const failure of [await run(["guide", "-"]), await run(["--owner", ...args]),
      await run(args, doc, ""), await run(args, { ...doc, actions: [] })]) expect(failure.code).not.toBe(0);
    expect(calls).toHaveLength(0);
    const good = await run();
    expect(good.err).toBe("");
    expect(good.code).toBe(0);
    expect(JSON.parse(good.out)).toEqual({ ok: true, result: { ...target, width: 1, height: 1,
      capturedAt: expect.any(Number), point: { x: 0, y: 0 } } });
    expect(calls).toMatchObject([true, guidanceGeneration].map(guidance =>
      ({ method: "session.observe", params: { ...target, sessionId, watch: true, guidance } })));
    expect(requests[0]).not.toContain(guidanceGeneration);
    expect(requests[0]).toContain(png);
    expect(requests[0]).not.toContain(sessionId);
    for (disable of ["read", "share"] as const) {
      await usage.set("on");
      const blocked = await run();
      expect(blocked.out).toBe("");
      expect(blocked.code).not.toBe(0);
      expect(requests).toHaveLength(disable === "read" ? 1 : 2);
    }
    expect((await run()).code).not.toBe(0);
    expect(calls).toHaveLength(4);
    await usage.set("on");
    disable = undefined;
    for (override of [{ guidanceGeneration: undefined }, { guidanceGeneration: "bad" },
      { observation: undefined }, { observation: { mode: "passive-v1", cursorRefresh: "performed" } },
      { expired: true }, { windowId: "c".repeat(32) }, { capturedAt: 1 }, { image: "not PNG" }]) {
      const failed = await run();
      expect(failed.code).not.toBe(0);
      expect(failed.out).toBe("");
      expect(requests).toHaveLength(2);
    }
    for (override of [{ activeGeneration: undefined }, { activeGeneration: crypto.randomUUID() }]) {
      const stale = await run();
      expect(stale.code).not.toBe(0);
      expect(stale.out).toBe("");
      expect(stale.err).not.toContain(guidanceGeneration);
    }
    for (denial of ["SESSION_NOT_OWNED", "POLICY_DENIED", "PAUSED"]) {
      const denied = await run();
      expect(denied.out).toBe("");
      expect(denied.err).not.toContain("private detail");
      expect(JSON.parse(denied.err).error.code).toBe(denial);
    }
    expect(requests).toHaveLength(4);
    denial = undefined; override = {};
    const native = await run(args, { ...doc, protocol: "ollama" });
    expect(native.err).toBe("");
    expect(JSON.parse(native.out).result.point).toEqual({ x: 0, y: 0 });
    expect(requests).toHaveLength(5);
    expect(JSON.parse(requests[4]!).messages[1]).toEqual({ role: "user", content: doc.task, images: [png] });
    expect(requests[4]).not.toContain(sessionId);
    expect(requests[4]).not.toContain(guidanceGeneration);
  } finally { broker.stop(true); model.stop(true); await rm(dir, { recursive: true, force: true }); }
}, 20000);

test("guide stream answers before EOF, binds destination and checks consent for every point", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orbit-stream-"));
  const socket = join(dir, "broker.sock"), usage = new ConversationUsage("stream-test", dir);
  const tasks: string[] = [];
  let captures = 0;
  const broker = Bun.serve({ unix: socket, async fetch(req) {
    const { watch, guidance } = (await req.json()).params;
    if (!watch) return new Response(null, { status: 400 });
    if (guidance === guidanceGeneration) return Response.json({ ok: true, result: { activeGeneration: guidance } });
    captures++;
    return Response.json({ ok: true, result: { ...frame(), observation: { mode: "passive-v1", cursorRefresh: "omitted" } } });
  } });
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    tasks.push(await req.text());
    if (new URL(req.url).pathname === "/api/chat") return Response.json({ model: "local", done: true, done_reason: "stop",
      message: { role: "assistant", content: JSON.stringify({ x: 0, y: 0 }) } });
    return Response.json({ object: "chat.completion", id: "demo", choices: [{ index: 0, finish_reason: "stop",
      message: { role: "assistant", content: JSON.stringify({ x: 0, y: 0 }) } }] });
  } });
  const start = () => Bun.spawn(["bin/sbar-orbit", "guide", "--share-stream", "-"], { env: { PATH: process.env.PATH, HOME: dir,
    ORBIT_USAGE_DIR: dir, ORBIT_SOCKET: socket, ORBIT_CONVERSATION_ID: "stream-test" },
    stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const doc = { ...target, sessionId: crypto.randomUUID(), port: model.port, model: "local", task: "Locate Save", count: 3 };
  const line = (data: unknown) => JSON.stringify(data) + "\n";
  const proc = start();
  try {
    const reader = proc.stdout.getReader();
    for (const request of [doc, { task: "Locate Print" }]) {
      proc.stdin.write(line(request));
      await proc.stdin.flush();
      const reply = await reader.read();
      expect(reply.done).toBe(false);
      expect(JSON.parse(new TextDecoder().decode(reply.value)).result.point).toEqual({ x: 0, y: 0 });
    }
    await usage.set("off");
    proc.stdin.write(line({ task: "Locate Exit" }));
    await proc.stdin.end();
    expect(await proc.exited).not.toBe(0);
    expect((await reader.read()).done).toBe(true);
    expect(tasks[1]).toContain("Locate Print");
    expect(captures).toBe(2);
    await usage.set("on");
    for (const input of [line(doc) + line({ task: "bad", port: 8081 }), line({ ...doc, count: 65 }),
      "secret-invalid-json\n", JSON.stringify({ ...doc, count: 1 }).padEnd(65537) + "\n", JSON.stringify(doc)]) {
      const bad = start();
      bad.stdin.write(input); await bad.stdin.end();
      expect(await bad.exited).not.toBe(0);
      expect(await new Response(bad.stderr).text()).not.toContain("secret-invalid-json");
    }
    expect(captures).toBe(3);
    expect(tasks).toHaveLength(3);
    const good = start();
    good.stdin.write(JSON.stringify({ ...doc, count: 2 }).padEnd(65536) + "\n"
      + line({ task: "second" }) + line({ task: "third" }));
    expect(await good.exited).toBe(0);
    expect((await new Response(good.stdout).text()).trim().split("\n")).toHaveLength(2);
    expect(tasks).toHaveLength(5);
    expect(captures).toBe(5);
    const native = start();
    native.stdin.write(line({ ...doc, protocol: "ollama" }) + line({ task: "native" })
      + line({ task: "switch", protocol: "openai" }));
    await native.stdin.end();
    expect(await native.exited).not.toBe(0);
    expect((await new Response(native.stdout).text()).trim().split("\n")).toHaveLength(2);
    expect(JSON.parse(tasks[6]!).messages[1].images).toEqual([png]);
    expect(tasks).toHaveLength(7);
    expect(captures).toBe(7);
  } finally { proc.kill(); broker.stop(true); model.stop(true); await rm(dir, { recursive: true, force: true }); }
}, 15000);

test("a pending usage denial wins over a completed response", async () => {
  const checking = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const usage = new ConversationUsage("in-memory-test");
  let reads = 0;
  usage.assertEnabled = async () => {
    if (++reads === 1) return;
    checking.resolve();
    await release.promise;
    throw new Error("Usage revoked");
  };
  const result = usage.whileEnabled(async () => {
    await checking.promise;
    setImmediate(() => release.resolve());
    return "late response";
  });
  await expect(result).rejects.toThrow("Usage revoked");
  expect(reads).toBe(2);
});

test("conversation off cuts pending vision HTTP before headers and during a stalled body", async () => {
  const { createServer } = await import("node:http");
  const dir = await mkdtemp(join(tmpdir(), "orbit-abort-"));
  const socket = join(dir, "broker.sock"), usage = new ConversationUsage("abort-test", dir);
  const checking = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let stall = false;
  const broker = Bun.serve({ unix: socket, async fetch(req) {
    if ((await req.json()).params.guidance === guidanceGeneration) {
      if (stall) { checking.resolve(); await release.promise; }
      return Response.json({ ok: true, result: { activeGeneration: guidanceGeneration } });
    }
    return Response.json({ ok: true, result: { ...frame(), observation: { mode: "passive-v1", cursorRefresh: "omitted" } } });
  } });
  try {
    for (const verb of ["list", "check", "compare", "--share-window", "--share-stream"]) {
      stall = verb === "--share-stream";
      let calls = 0;
      const received = Promise.withResolvers<void>(), closed = Promise.withResolvers<void>();
      const server = createServer((req, res) => {
        calls++;
        req.resume();
        res.on("close", () => closed.resolve());
        if (verb !== "list" && verb !== "--share-window") res.write("{\"partial\":");
        received.resolve();
      });
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("Missing port");
      const port = addr.port, guide = verb.startsWith("--"), model = "test";
      const doc = guide ? { ...target, sessionId: crypto.randomUUID(), task: "Locate", port, model,
        ...(verb === "--share-stream" ? { count: 2 } : {}) }
        : verb === "list" ? { port } : verb === "compare" ? { port, models: [model, "other"] } : { port, model };
      await usage.set("on");
      const proc = Bun.spawn(["bin/sbar-orbit", guide ? "guide" : "vision", verb, "-"], {
        env: { HOME: dir, PATH: process.env.PATH, ORBIT_SOCKET: socket, ORBIT_USAGE_DIR: dir, ORBIT_CONVERSATION_ID: "abort-test" },
        stdin: new Blob([JSON.stringify(doc), "\n", verb === "--share-stream" ? JSON.stringify({ task: "next" }) + "\n" : ""]),
        stdout: "pipe", stderr: "pipe" });
      try {
        await Promise.race([received.promise, proc.exited.then(() => { throw new Error("No model request"); })]);
        // Even when the broker stalls during an inference check, off must still interrupt HTTP.
        if (verb === "--share-stream") await Promise.race([checking.promise,
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("No session check")), 2000).unref())]);
        const start = performance.now();
        await usage.set("off");
        const finished = await Promise.race([Promise.all([closed.promise, proc.exited]).then(() => true),
          new Promise<boolean>(resolve => setTimeout(() => resolve(false), 1500).unref())]);
        expect(finished).toBe(true);
        expect(performance.now() - start).toBeLessThan(1500);
        expect(await proc.exited).not.toBe(0);
        expect(await new Response(proc.stdout).text()).toBe("");
        expect(JSON.parse(await new Response(proc.stderr).text()).error.code).toBe("ORBIT_DISABLED");
        expect(calls).toBe(1);
      } finally { proc.kill(); await proc.exited; server.closeAllConnections(); server.close(); }
    }
  } finally { release.resolve(); broker.stop(true); await rm(dir, { recursive: true, force: true }); }
}, 15000);
