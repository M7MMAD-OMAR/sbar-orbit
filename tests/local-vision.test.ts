import { expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { localVisionTurn } from "../src/local-vision";
import { initializeProviderClaims } from "../src/provider-claims";
import { renderAct, renderObservation } from "../src/observation-output";

const target = { appId: "a".repeat(32), windowId: "b".repeat(32) };
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const frame = () => ({ ...target, mimeType: "image/png", image: png, width: 1, height: 1, surfaceWidth: 1, surfaceHeight: 1, capturedAt: Date.now() });
const receipt = { type: "move", index: 0, status: "ok" };
const result = () => ({ ok: true, completed: 1, receipts: [receipt], capture: frame() });
const move = { type: "move", x: 0, y: 0 } as const;
const allow = async () => true;
const guide = { mode: "guide" } as const;
const point = { x: 0, y: 0 };
const completion = (data: unknown) => ({ object: "chat.completion", id: "chatcmpl_1",
  choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(data) } }] });

function fixture(reply: (req: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: reply });
  const controller = new AbortController();
  const config = { port: server.port!, model: "vision:test", task: "Locate the icon" };
  const calls: string[] = [];
  const client = { async callTool(plan: { name: string }) {
    calls.push(plan.name);
    return plan.name === "orbit_act" ? renderAct(result()) : renderObservation(frame());
  } };
  return { server, config, calls, controller, run: (operation: Parameters<typeof localVisionTurn>[5],
    share: Parameters<typeof localVisionTurn>[4] = allow) =>
    localVisionTurn(client, target, controller.signal, config, share, operation) };
}

test("Ollama has no durable response ID and cannot request input or share in act mode", async () => {
  let reads = 0;
  const op = { mode: "act", store: "unused", approve: allow } as const;
  await expect(localVisionTurn({ async callTool() { reads++; throw new Error("unexpected capture"); } },
    target, new AbortController().signal, { protocol: "ollama", port: 11434, model: "vision", task: "Move" },
    allow, op)).rejects.toThrow("guidance only");
  expect(reads).toBe(0);
});

test("point on authorized frame without input or host identifiers", async () => {
  const requests: string[] = [];
  const f = fixture(async req => {
    requests.push(req.method, new URL(req.url).pathname, await req.text());
    return Response.json(completion(point));
  });
  try {
    await expect(f.run(guide, async () => false)).rejects.toThrow("Sharing denied");
    expect(requests).toEqual([]);
    const answer = await f.run(guide, async source => source.frame.data === png && source.port === f.config.port);
    expect(answer.mode === "guide" && answer.point).toEqual(point);
    expect(f.calls).toEqual(["orbit_observe", "orbit_observe"]);
    expect(requests.slice(0, 2)).toEqual(["POST", "/v1/chat/completions"]);
    const raw = requests[2]!;
    expect(raw).not.toContain(target.windowId);
    expect(raw).not.toContain(target.appId);
    expect(JSON.parse(raw).messages[1].content).toEqual([{ type: "text", text: f.config.task },
      { type: "image_url", image_url: { url: `data:image/png;base64,${png}` } }]);
  } finally { f.server.stop(true); }
});

test("verified local proposal requires actual host confirmation after the action", async () => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "orbit-local-"));
  const store = join(dir, "ledger");
  let prompt = "";
  const f = fixture(async req => {
    prompt = (await req.json()).messages[0].content;
    return Response.json(completion({ actions: [move] }));
  });
  try {
    initializeProviderClaims(store);
    await expect(f.run({ mode: "act", store, approve: allow, verify: async ({ plan }, signal) => {
      expect(signal).toBe(f.controller.signal);
      expect(plan.arguments.actions).toEqual([{ ...target, ...move }]);
      f.calls.push("verify"); return false;
    } })).rejects.toThrow("Postcondition unconfirmed");
    expect(prompt).toContain("exactly one action");
    expect(f.calls).toEqual(["orbit_observe", "orbit_observe", "orbit_act", "verify"]);
  } finally { f.server.stop(true); await rm(dir, { recursive: true, force: true }); }
});

test("local actions require a fresh completion, recheck and exact approval", async () => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "orbit-local-"));
  const store = join(dir, "ledger");
  const f = fixture(() => Response.json(completion({ actions: [move] })));
  try {
    initializeProviderClaims(store);
    const act = { mode: "act", store, approve: async () => { f.calls.push("review"); return true; } } as const;
    expect((await f.run(act)).mode).toBe("act");
    await expect(f.run(act)).rejects.toThrow("Duplicate");
    expect(f.calls).toEqual(["orbit_observe", "review", "orbit_observe", "orbit_act", "orbit_observe"]);
  } finally { f.server.stop(true); await rm(dir, { recursive: true, force: true }); }
});

test("no redirect, oversized output, invalid points or partial results", async () => {
  let hits = 0;
  const replies = [() => Response.redirect(`http://127.0.0.1:${f.config.port}/other`, 307),
    () => new Response("x".repeat(70000)), () => Response.json(completion({ x: 1, y: 0 })),
    () => Response.json(completion({ ...point, actions: [move] })),
    () => Response.json({ ...completion(point), choices: [{ ...completion(point).choices[0], finish_reason: "length" }] })];
  const f = fixture(() => replies[hits++]!());
  try {
    for (const error of ["refused", "too large", "valid point", "valid point", "Rejected"])
      await expect(f.run(guide)).rejects.toThrow(error);
    expect(hits).toBe(5);
  } finally { f.server.stop(true); }
});

test("deadline covers a stalled response body", async () => {
  const f = fixture(() => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode("{")); },
  })));
  try {
    Object.assign(f.config, { timeoutMs: 100 });
    await expect(f.run(guide)).rejects.toThrow("cancelled");
  } finally { f.server.stop(true); }
}, 2000);

test("cancel a pending sharing prompt without waiting for the dialog", async () => {
  const f = fixture(() => Response.json(completion(point)));
  try {
    await expect(f.run(guide, async () => {
      f.controller.abort(new Error("owner stop"));
      return new Promise(resolve => setTimeout(() => resolve(false), 100));
    })).rejects.toThrow("owner stop");
  } finally { f.server.stop(true); }
});

test("reject unadvertised right click before touching the ledger", async () => {
  const f = fixture(() => Response.json(completion({ actions: [{ type: "click", button: "right", ...point }] })));
  try {
    await expect(f.run({ mode: "act", store: "unused", approve: allow })).rejects.toThrow("No valid proposal");
  } finally { f.server.stop(true); }
});

test("cancellation during local inference prevents review", async () => {
  const f = fixture(() => { f.controller.abort(); return Response.json(completion({ actions: [move] })); });
  try {
    await expect(f.run({ mode: "act", store: "unused", approve: allow })).rejects.toThrow();
    expect(f.calls).toEqual(["orbit_observe"]);
  } finally { f.server.stop(true); }
});
