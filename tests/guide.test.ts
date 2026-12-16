import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationUsage } from "../src/conversation-usage";
const target = { appId: "a".repeat(32), windowId: "b".repeat(32) };
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const frame = () => ({ ...target, mimeType: "image/png", image: png, width: 1, height: 1, surfaceWidth: 1, surfaceHeight: 1, capturedAt: Date.now() });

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
    calls.push(await req.json());
    if (denial) return Response.json({ ok: false, error: { code: denial, message: "private detail" } });
    if (disable === "read") await usage.set("off");
    return Response.json({ ok: true, result: { ...frame(), observation: { mode: "passive-v1", cursorRefresh: "omitted" }, ...override } });
  } });
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    requests.push(await req.text());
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
    expect(calls).toMatchObject([{ method: "session.observe", params: { ...target, sessionId, watch: true } }]);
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
    expect(calls).toHaveLength(3);
    await usage.set("on");
    disable = undefined;
    for (override of [{ observation: undefined }, { observation: { mode: "passive-v1", cursorRefresh: "performed" } },
      { expired: true }, { windowId: "c".repeat(32) }, { capturedAt: 1 }, { image: "not PNG" }]) {
      const failed = await run();
      expect(failed.code).not.toBe(0);
      expect(failed.out).toBe("");
      expect(requests).toHaveLength(2);
    }
    for (denial of ["SESSION_NOT_OWNED", "POLICY_DENIED", "PAUSED"]) {
      const denied = await run();
      expect(denied.out).toBe("");
      expect(denied.err).not.toContain("private detail");
      expect(JSON.parse(denied.err).error.code).toBe(denial);
    }
    expect(requests).toHaveLength(2);
  } finally { broker.stop(true); model.stop(true); await rm(dir, { recursive: true, force: true }); }
}, 20000);
