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
  let mode = "normal";
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    calls.push(`${req.method} ${new URL(req.url).pathname}`);
    if (mode === "redirect") return Response.redirect(new URL("/other", req.url), 307);
    if (req.method === "GET") {
      const id = mode === "invalid" ? "a\nsecret" : "demo/model:v1";
      return Response.json({ object: "list", data: [{ id }, { id, metadata: "private" }] });
    }
    const body = await req.json() as { messages: { content: { image_url: { url: string } }[] }[] };
    const point = locate(body.messages[1]!.content[1]!.image_url.url);
    points.add(JSON.stringify(point));
    if (mode === "off") await usage.set("off");
    if (points.size === 2) point.x = 0;
    return Response.json({ object: "chat.completion", model: mode === "swap" ? "other" : "demo/model:v1",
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
    expect(calls).toHaveLength(0);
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
    mode = "off";
    const blocked = await run("check", doc);
    expect(blocked.out).toBe("");
    expect(blocked.code).not.toBe(0);
    expect(calls).toHaveLength(8);
  } finally { server.stop(true); await rm(dir, { recursive: true, force: true }); }
}, 20000);
