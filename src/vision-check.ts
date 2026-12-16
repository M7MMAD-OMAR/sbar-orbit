import { deflateSync } from "node:zlib";
import { z } from "zod";
import type { ConversationUsage } from "./conversation-usage";
import { OrbitError } from "./errors";
import { listLocalModels, localModelId, localProtocol, localVisionTurn } from "./local-vision";
import { renderObservation } from "./observation-output";

const endpoint = z.object({ protocol: localProtocol, port: z.number().int().min(1).max(65535) }).strict();
const check = endpoint.extend({ model: z.string().trim().min(1).max(256) });
const width = 480, height = 320, radius = 32;
const target = { appId: "0".repeat(32), windowId: "1".repeat(32) };

function uint(value: number) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

function chunk(name: string, data: Buffer) {
  const payload = Buffer.concat([Buffer.from(name), data]);
  return Buffer.concat([uint(data.length), payload, uint(Bun.hash.crc32(payload))]);
}

// RGB scanlines with filter byte 0. No screen capture or filesystem input.
function chart(cx: number, cy: number) {
  const stride = 1 + width * 3;
  const pixels = Buffer.alloc(height * stride, 255);
  for (let y = 0; y < height; y++) pixels[y * stride] = 0;
  for (let y = cy - radius; y < cy + radius; y++) {
    for (let x = cx - radius; x < cx + radius; x++) {
      pixels.writeUIntBE(0xff0000, y * stride + 1 + x * 3, 3);
    }
  }
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.concat([uint(width), uint(height), Buffer.from([8, 2, 0, 0, 0])])),
    chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}

async function score({ port, protocol }: z.output<typeof endpoint>, model: string, usage: ConversationUsage) {
  const samples = [];
  for (const [x, y] of [[80, 80], [400, 160], [240, 256]] as const) {
    await usage.assertEnabled();
    const image = chart(x, y);
    const start = performance.now();
    const hint = await usage.whileEnabled(signal => localVisionTurn({ async callTool(plan) {
      if (plan.name !== "orbit_observe") throw new Error("Only synthetic observations are supported");
      return renderObservation({ ...target, image, mimeType: "image/png", width, height,
        surfaceWidth: width, surfaceHeight: height, capturedAt: Date.now() });
    } }, target, signal, { port, protocol, model, task: "Point to the center of the red square." },
    async () => { await usage.assertEnabled(); return true; }, { mode: "guide" }));
    const ms = Math.round((performance.now() - start) * 100) / 100;
    if (hint.mode !== "guide") throw new Error("No point");
    const dx = hint.point.x - x, dy = hint.point.y - y;
    samples.push({ ms, reportedModel: hint.reportedModel,
      hit: dx >= -radius && dx < radius && dy >= -radius && dy < radius,
      errorPx: Math.round(Math.hypot(dx, dy) * 10) / 10 });
  }
  return { hits: samples.filter(sample => sample.hit).length, samples,
    medianMs: samples.map(sample => sample.ms).sort((a, b) => a - b)[1]! };
}

const comparison = endpoint.extend({ models: z.array(localModelId).min(2).max(6)
  .refine(ids => new Set(ids).size === ids.length) });

async function compare(document: unknown, usage: ConversationUsage) {
  const config = comparison.safeParse(document);
  if (!config.success) throw new OrbitError("INVALID_REQUEST", "Supply {port, models} with 2 to 6 distinct local model IDs");
  const results = [];
  let recommendedModel: string | null = null, fastest = Infinity;
  for (const model of config.data.models) {
    await usage.assertEnabled();
    try {
      const report = await score(config.data, model, usage);
      const status = report.hits !== report.samples.length ? "miss"
        : report.samples.every(s => s.reportedModel === model) ? "eligible" : "unconfirmed";
      if (status === "eligible" && report.medianMs < fastest) {
        fastest = report.medianMs;
        recommendedModel = model;
      }
      results.push({ model, status, ...report });
    } catch (error) {
      if (error instanceof OrbitError) throw error;
      results.push({ model, status: "failed" });
    }
    await usage.assertEnabled();
  }
  return { recommendedModel, results };
}

export async function inspectVision(verb: "list" | "check" | "compare", document: unknown, usage: ConversationUsage) {
  if (verb === "compare") return compare(document, usage);
  const config = (verb === "list" ? endpoint : check).safeParse(document);
  if (!config.success) throw new OrbitError("INVALID_REQUEST", "Supply {port} for list or {port, model} for check");
  await usage.assertEnabled();
  try {
    const { port } = config.data;
    if (verb === "list") return { models: await usage.whileEnabled(signal => listLocalModels(port, signal, config.data.protocol)) };
    const { model } = check.parse(config.data);
    return await score(config.data, model, usage);
  } catch {
    await usage.assertEnabled();
    throw new OrbitError("INVALID_REQUEST", verb === "list" ? "Cannot read local model list"
      : "Local vision check failed. Check the server, model and JSON point support.");
  }
}
