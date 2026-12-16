import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { ConversationUsage } from "../src/conversation-usage";

function locate(url: string) {
  const data = Buffer.from(url.slice("data:image/png;base64,".length), "base64");
  const width = data.readUInt32BE(16), height = data.readUInt32BE(20);
  const pixels = inflateSync(data.subarray(41, 41 + data.readUInt32BE(33)));
  let x = 0, y = 0, count = 0;
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    if (pixels.readUIntBE(row * (width * 3 + 1) + 1 + col * 3, 3) !== 0xff0000) continue;
    x += col; y += row; count++;
  }
  if (count !== 4096) throw new Error("Unexpected red area");
  return { x: Math.round(x / count), y: Math.round(y / count) };
}

test("launcher lists only the requested endpoint and scores actual PNG pixels without a broker", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orbit-vision-"));
  const usage = new ConversationUsage("probe", dir);
  const calls: string[] = [], points = new Set<string>();
  const history: string[] = [];
  let mode = "normal";
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    calls.push(`${req.method} ${new URL(req.url).pathname}`);
    if (mode === "ollama") {
      if (req.method === "GET") return Response.json({ models: [{ name: "vision:2b" }, { name: "vision:2b" }] });
      const { model, messages, stream, options } = await req.json();
      if (stream !== false || options.temperature !== 0 || typeof messages[1].content !== "string"
          || messages[1].images.length !== 1 || req.headers.has("authorization")) return new Response(null, { status: 400 });
      const point = locate("data:image/png;base64," + messages[1].images[0]);
      const message = { role: "assistant", content: JSON.stringify(point), tool_calls: model === "tool" ? [{}] : undefined };
      return Response.json({ done: model !== "partial", done_reason: model === "short" ? "length" : "stop",
        model: model === "swap" ? "other" : model, message });
    }
    if (mode === "redirect") return Response.redirect(new URL("/other", req.url), 307);
    if (req.method === "GET") {
      const id = mode === "invalid" ? "a\nsecret" : "demo/model:v1";
      return Response.json({ object: "list", data: [{ id }, { id, metadata: "private" }] });
    }
    const body = await req.json() as { model: string; messages: { content: { image_url: { url: string } }[] }[] };
    const point = locate(body.messages[1]!.content[1]!.image_url.url);
    points.add(JSON.stringify(point));
    if (mode === "off") await usage.set("off");
    if (mode === "normal" && points.size === 2) point.x = 0;
    if (mode === "compare" || mode === "off") history.push(body.model);
    if (body.model === "unavailable") return new Response("private", { status: 503 });
    if (body.model === "slow") await new Promise(resolve => setTimeout(resolve, 15));
    if (body.model === "miss") point.x = 0;
    const model = mode === "swap" || body.model === "swap" ? "other" : body.model === "silent" ? undefined : body.model;
    return Response.json({ object: "chat.completion", model,
      id: "trial", choices: [{ index: 0, finish_reason: "stop",
      message: { role: "assistant", content: JSON.stringify(point) } }] });
  } });
  async function run(verb: string, doc: unknown = { port: server.port }) {
    const child = Bun.spawn(["bin/sbar-orbit", "vision", verb, "-"], { env: { HOME: dir, PATH: process.env.PATH,
      ORBIT_SOCKET: join(dir, "missing.sock"), ORBIT_USAGE_DIR: dir, ORBIT_CONVERSATION_ID: "probe" },
      stdin: new Blob([JSON.stringify(doc)]), stdout: "pipe", stderr: "pipe" });
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { code, out, err };
  }
  try {
    expect((await run("list", { port: server.port, host: "localhost" })).code).not.toBe(0);
    expect((await run("list", { port: server.port, protocol: "auto" })).code).not.toBe(0);
    expect(calls).toHaveLength(0);
    mode = "ollama";
    const native = { port: server.port, protocol: "ollama" };
    expect(JSON.parse((await run("list", native)).out).result.models).toEqual(["vision:2b"]);
    expect(JSON.parse((await run("check", { ...native, model: "vision:2b" })).out).result.hits).toBe(3);
    const ranking = await run("compare", { ...native, models: ["partial", "tool", "short", "swap", "vision:2b"] });
    expect(JSON.parse(ranking.out).result.recommendedModel).toBe("vision:2b");
    expect(JSON.parse(ranking.out).result.results.map((item: { status: string }) => item.status))
      .toEqual(["failed", "failed", "failed", "failed", "eligible"]);
    expect(calls.splice(0)).toEqual(["GET /api/tags", ...Array(10).fill("POST /api/chat")]);
    mode = "normal";
    const list = await run("list");
    expect(list.err).toBe("");
    expect(JSON.parse(list.out).result).toEqual({ models: ["demo/model:v1"] });
    const doc = { port: server.port, model: "demo/model:v1" };
    const result = await run("check", doc);
    expect(result.err).toBe("");
    const { hits, samples, medianMs } = JSON.parse(result.out).result;
    expect(points.size).toBe(3);
    expect(hits).toBe(2);
    expect(samples[0].reportedModel).toBe(doc.model);
    expect(samples.map((s: { errorPx: number }) => s.errorPx)).toEqual([0, 400, 0]);
    expect(medianMs).toBe(samples.map((s: { ms: number }) => s.ms).sort((a: number, b: number) => a - b)[1]);
    expect(calls).toEqual(["GET /v1/models", ...Array(3).fill("POST /v1/chat/completions")]);
    for (mode of ["invalid", "redirect"]) {
      const bad = await run("list");
      expect(bad.code).not.toBe(0);
      expect(bad.err).not.toContain("secret");
    }
    expect(calls).toHaveLength(6);
    mode = "swap";
    expect((await run("check", doc)).code).not.toBe(0);
    expect(calls).toHaveLength(7);
    mode = "compare";
    const compare = (models: string[]) => run("compare", { port: server.port, models });
    for (const ids of [["one"], ["a", "a"], ["x", "bad id"], ["a", "b", "c", "d", "e", "f", "g"]])
      expect((await compare(ids)).code).not.toBe(0);
    expect(calls).toHaveLength(7);
    const candidates = ["miss", "swap", "silent", "slow", "fast"];
    const ranked = await compare(candidates);
    expect(ranked.err).toBe("");
    expect(ranked.code).toBe(0);
    const { results, recommendedModel } = JSON.parse(ranked.out).result;
    expect(results.map((r: { status: string }) => r.status)).toEqual(["miss", "failed", "unconfirmed", "eligible", "eligible"]);
    expect(results[0].hits).toBe(0);
    expect(results[2].hits).toBe(3);
    expect(recommendedModel).toBe(results[3].medianMs <= results[4].medianMs ? "slow" : "fast");
    expect(history).toEqual(candidates.flatMap(id => Array(id === "swap" ? 1 : 3).fill(id)));
    const none = await compare(["silent", "miss"]);
    expect(JSON.parse(none.out).result.recommendedModel).toBeNull();
    const failed = await compare(["unavailable", "swap"]);
    expect(failed.code).toBe(0);
    expect(failed.out).not.toContain("private");
    expect(JSON.parse(failed.out).result).toEqual({ recommendedModel: null, results: [
      { model: "unavailable", status: "failed" }, { model: "swap", status: "failed" },
    ] });
    const beforeOff = history.length;
    mode = "off";
    const interrupted = await compare(["first", "second"]);
    expect(interrupted.code).not.toBe(0);
    expect(interrupted.out).toBe("");
    expect(history.slice(beforeOff)).toEqual(["first"]);
    await usage.set("on");
    const beforeCheck = calls.length;
    const blocked = await run("check", doc);
    expect(blocked.out).toBe("");
    expect(blocked.code).not.toBe(0);
    expect(calls).toHaveLength(beforeCheck + 1);
  } finally { server.stop(true); await rm(dir, { recursive: true, force: true }); }
}, 20000);
