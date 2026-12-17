import { test, expect } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationUsage } from "../src/conversation-usage";
import { initializeProviderClaims } from "../src/provider-claims";

test("private pipe host binds disclosure, input and outcome to separate decisions", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "orbit-review-"));
  const store = join(root, "ledger"), socket = join(root, "broker.sock"), sessionId = crypto.randomUUID();
  const target = { appId: "a".repeat(32), windowId: "b".repeat(32) };
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const events: string[] = [];
  const usage = new ConversationUsage("review", root);
  let generation = crypto.randomUUID(), inputRevision = crypto.randomUUID();
  const broker = Bun.serve({ unix: socket, async fetch(req) {
    const { method, params } = await req.json();
    if (method === "caller.detach") return Response.json({ ok: true, result: {} });
    if (params.sessionId !== sessionId) throw new Error();
    if (params.guidance === generation) return Response.json({ ok: true, result: { activeGeneration: generation } });
    if (method === "session.act" && (params.capture.reviewGeneration !== generation || params.capture.inputRevision !== inputRevision)) throw new Error();
    if (method === "session.act") inputRevision = crypto.randomUUID();
    events.push(method);
    const capture = { ...target, mimeType: "image/png", image: png, width: 1, height: 1,
      surfaceWidth: 1, surfaceHeight: 1, capturedAt: Date.now() };
    return Response.json({ ok: true, result: method === "session.act" ? { capture, ok: true, completed: 1,
      receipts: [{ index: 0, type: "move", status: "ok" }] } : { ...capture, guidanceGeneration: generation, inputRevision,
        observation: { mode: "passive-v1", cursorRefresh: "omitted" } } });
  } });
  let id = "first", original: string | undefined;
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const text = await req.text();
    events.push(text.includes(png) && !text.includes(sessionId) ? "model" : "invalid");
    if (new URL(req.url).pathname === "/api/chat") {
      const { format, messages, stream } = JSON.parse(text);
      const turn = format.properties.turn.enum[0];
      if (stream !== false || !messages[0].content.includes(turn) || messages[1].images[0] !== png) throw new Error();
      const move = { type: "move", x: 0, y: 0 };
      const content = JSON.stringify({ turn: id === "repeat" ? original : id === "missing" ? undefined : turn,
        actions: id === "two" ? [move, move] : id === "unsure" ? [] : [move] });
      original ??= turn;
      return Response.json({ model: "test", done: true, done_reason: "stop", message: { role: "assistant", content } });
    }
    return Response.json({ object: "chat.completion", model: "test", id, choices: [{ index: 0, finish_reason: "stop",
      message: { role: "assistant", content: JSON.stringify({ actions: [{ type: "move", x: 0, y: 0 }] }) } }] });
  } });
  async function run(mode: string, protocol?: "ollama" | "openai", stream = false) {
    events.length = 0;
    const proc = Bun.spawn([process.execPath, "scripts/review-local.ts", ...(stream ? ["--stream"] : [])], { stdin: "pipe", stdout: "pipe", stderr: "pipe",
      env: { HOME: root, PATH: process.env.PATH, ORBIT_USAGE_DIR: root, ORBIT_CONVERSATION_ID: "review",
        ORBIT_SESSION_ID: sessionId, ORBIT_SOCKET: socket, ORBIT_CLAIMS_DIR: store } });
    const send = async (value: unknown) => { proc.stdin.write(JSON.stringify(value) + "\n"); await proc.stdin.flush(); };
    try {
      await send({ ...target, ...(stream ? { count: 2 } : {}), protocol, port: model.port, model: "test", task: "private task" });
      let pending = "", previous = "", first = "";
      let approvedId: string | undefined;
      const stages: string[] = [];
      for await (const chunk of proc.stdout.pipeThrough(new TextDecoderStream())) {
        pending += chunk;
        if (!pending.endsWith("\n")) continue;
        const { stage, evidence, nonce, requestId } = JSON.parse(pending);
        pending = "";
        stages.push(stage);
        if (stage === "verified") {
          expect(requestId).toBe(approvedId);
          if (stream && stages.length === 4) {
            if (mode === "pause") generation = crypto.randomUUID();
            id += "-next";
            await send({ task: "next", ...(mode === "redirect" ? { port: 1 } : {}) });
          }
          continue;
        }
        if (stream && stages.length === 5) expect(evidence.task).toBe("next");
        if (stream && stages.length === 6) {
          expect(nonce).not.toBe(first);
          expect(evidence.arguments.requestId).not.toBe(approvedId);
          if (mode === "reuse") { await send({ stage, nonce: first, accept: true }); continue; }
        }
        if (stage === "approve") first ||= nonce;
        if (stage === "share") { expect(evidence.frame.data).toBe(png); expect(evidence.protocol).toBe(protocol ?? "openai"); }
        if (stage === "approve") {
          approvedId = evidence.arguments.requestId;
          expect(approvedId).toBeString();
          expect(evidence.arguments.actions).toEqual([{ ...target, type: "move", x: 0, y: 0 }]);
          if (mode === "eof") { proc.stdin.end(); continue; }
          if (mode === "off") { await usage.set("off"); continue; }
        }
        if (stage === "verify") {
          expect(evidence.after.data).toBe(png);
          expect(evidence.plan.arguments.requestId).toBe(approvedId);
        }
        await send({ stage, nonce: mode === "stale" && stage === "approve" ? previous : nonce, accept: mode !== stage });
        previous = nonce;
      }
      expect(await proc.exited).toBe(mode === "ok" ? 0 : 1);
      const error = await new Response(proc.stderr).text();
      expect(error).not.toContain("private task");
      expect(error).not.toContain(png);
      return stages;
    } finally { proc.kill(); }
  }
  try {
    initializeProviderClaims(store);
    expect(await run("share")).toEqual(["share"]);
    expect(events).toEqual(["session.observe"]);
    expect(await run("ok")).toEqual(["share", "approve", "verify", "verified"]);
    expect(events).toEqual(["session.observe", "model", "session.observe", "session.act"]);
    expect(await run("replay")).toEqual(["share"]);
    expect(events).toEqual(["session.observe", "model"]);
    id = "native";
    expect(await run("ok", "ollama")).toEqual(["share", "approve", "verify", "verified"]);
    expect(events).toEqual(["session.observe", "model", "session.observe", "session.act"]);
    for (id of ["repeat", "missing", "two", "unsure"]) {
      expect(await run("invalid", "ollama")).toEqual(["share"]);
      expect(events).toEqual(["session.observe", "model"]);
    }
    id = "fresh";
    expect(await run("approve", "ollama")).toEqual(["share", "approve"]);
    expect(events).toEqual(["session.observe", "model"]);
    const complete = ["share", "approve", "verify", "verified"];
    for (const mode of ["ok", "reuse", "redirect", "pause"]) {
      id = "stream-" + mode;
      const suffix = mode === "ok" ? complete : mode === "reuse" ? ["share", "approve"] : [];
      expect(await run(mode, "openai", true)).toEqual([...complete, ...suffix]);
      expect(events.filter(e => e === "session.act")).toHaveLength(mode === "ok" ? 2 : 1);
      expect(events.filter(e => e === "model")).toHaveLength(suffix.length ? 2 : 1);
    }
    const file = join(root, "request.json");
    await Bun.write(file, JSON.stringify({ ...target, port: model.port, model: "test", task: "private task" }));
    for (id of ["terminal-ok", "terminal-cancel"]) {
      events.length = 0;
      let output = "";
      const prompts: string[] = [];
      const proc = Bun.spawn([process.execPath, "scripts/review-terminal.ts", file], {
        env: { HOME: root, PATH: process.env.PATH, TERM: "xterm-kitty", KITTY_WINDOW_ID: "1", ORBIT_USAGE_DIR: root,
          ORBIT_CONVERSATION_ID: "review", ORBIT_SESSION_ID: sessionId, ORBIT_SOCKET: socket, ORBIT_CLAIMS_DIR: store },
        terminal: { cols: 110, rows: 36, data(tty, data) {
          output += Buffer.from(data).toString();
          const image = /a=T,f=100,C=1,i=([0-9]+),/.exec(output);
          if (image && output.includes(png)) {
            output = "";
            tty.write(String.fromCharCode(27) + "_Gi=" + image[1] + ";OK" + String.fromCharCode(27, 92));
          }
          const prompt = /type ([0-9]{4}) to (share|approve|verify)/.exec(output);
          if (prompt) {
            prompts.push(prompt[2]!);
            output = "";
            tty.write(id === "terminal-cancel" && prompt[2] === "approve" ? "q" : prompt[1]!);
          }
        } } });
      const timeout = setTimeout(() => proc.kill(), 3500);
      try {
        const status = await proc.exited;
        const ok = id === "terminal-ok";
        expect(prompts).toEqual(ok ? ["share", "approve", "verify"] : ["share", "approve"]);
        expect(status).toBe(ok ? 0 : 1);
        expect(events.filter(e => e === "session.act")).toHaveLength(ok ? 1 : 0);
      } finally { clearTimeout(timeout); proc.terminal?.close(); }
    }
    id = "second";
    expect(await run("verify")).toEqual(["share", "approve", "verify"]);
    expect(events.filter(e => e === "session.act")).toHaveLength(1);
    for (id of ["stale", "approve", "eof", "off"]) {
      expect(await run(id)).toEqual(["share", "approve"]);
      expect(events).toEqual(["session.observe", "model"]);
    }
  } finally { broker.stop(true); model.stop(true); await rm(root, { recursive: true, force: true }); }
}, 15000);
