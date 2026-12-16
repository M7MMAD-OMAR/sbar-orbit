import { deflateSync } from "node:zlib";
import { renderObservation } from "../../src/observation-output";
import { watch, type Source } from "./stream";

function uint(n: number) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}
function chunk(type: string, data: Buffer) {
  const payload = Buffer.concat([Buffer.from(type), data]);
  return Buffer.concat([uint(data.length), payload, uint(Bun.hash.crc32(payload))]);
}
export const colors = { red: [230, 20, 20], green: [15, 200, 30], blue: [10, 35, 240] };
export function panel(color: keyof typeof colors, order?: (keyof typeof colors)[]) {
  const row = Buffer.alloc(320 * 3 + 1);
  row.fill(Buffer.from(colors[color]), 1);
  const rows = Array(180).fill(row);
  if (order) {
    row.fill(30, 1);
    const cards = Buffer.from(row);
    order.forEach((c, i) => cards.fill(Buffer.from(colors[c]), 1 + 3 * (20 + i * 100), 1 + 3 * (100 + i * 100)));
    rows.fill(cards, 50, 130);
  }
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.concat([uint(320), uint(180), Buffer.from([8, 2, 0, 0, 0])])),
    chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

export function fixture(sequence: (keyof typeof colors)[], revoked = new AbortController().signal): Source {
  let index = 0;
  const target = { conversationId: "fixture", sessionId: "fixture", workspace: 3, appId: "fixture", windowId: "panel" };
  return { target, revoked, async observe() {
    const color = sequence[index++];
    if (!color) throw new Error("Missing frame");
    return renderObservation({ appId: target.appId, windowId: target.windowId, width: 320, height: 180,
      image: panel(color), mimeType: "image/png", capturedAt: Date.now() });
  } };
}

if (import.meta.main) {
  const known = new Map(Object.keys(colors).map(c => [panel(c as keyof typeof colors), c]));
  const decide = async (png: string) => { await Bun.sleep(850); return known.get(png) ?? "unknown"; };
  const source = fixture(["red", "red", "green", "blue", "blue"]);
  const start = performance.now();
  const labels: string[] = [];
  const stats = await watch(source, decide, verdict => { labels.push(verdict.label); console.log(verdict); },
    5);
  console.log({ ...stats, elapsedMs: Math.round(performance.now() - start) });
  if (labels.join() !== "blue") throw new Error("Expected only the final blue panel");
}
