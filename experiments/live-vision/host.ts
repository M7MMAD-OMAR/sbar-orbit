// Interactive fixture only. The host reads the PNG, not a model endpoint.
import { randomInt } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { renderObservation } from "../../src/observation-output";
import { panel, type colors, fixture } from "./demo";
import { watch } from "./stream";

const source = fixture([]);
let order: (keyof typeof colors)[] = ["red", "green", "blue"];
function rotate() { order = [...order.slice(1), order[0]!]; }
for (let n = randomInt(3); n > 0; n--) rotate();
let captures = 0;
source.observe = async () => {
  if (++captures === 2) rotate();
  return renderObservation({ appId: "fixture", windowId: "panel", image: panel("red", order),
    width: 320, height: 180, capturedAt: Date.now(), mimeType: "image/png" });
};

const directory = await mkdtemp(join(tmpdir(), "orbit-panels-"));
const reader = createInterface({ input: process.stdin, output: process.stdout });
let count = 0;
try {
  const stats = await watch(source, async (png, signal) => {
    const path = join(directory, `${++count}.png`);
    await writeFile(path, Buffer.from(png, "base64"), { flag: "wx", mode: 0o600 });
    signal.throwIfAborted();
    const choice = await reader.question(`${path}
Blue panel from left (1/2/3)? `, { signal });
    if (!/^[123]$/.test(choice)) throw new Error("Invalid selection");
    return choice;
  }, ({ label, sequence, ageMs }) => {
    if (order[Number(label) - 1] !== "blue") throw new Error("Wrong selection");
    console.log({ sequence, ageMs, selected: label, fixtureState: "blue confirmed" });
  }, 3, 30000);
  console.log(stats);
  if (stats.published !== 1 || stats.stale !== 1) throw new Error("Expected one superseded answer");
} finally {
  reader.close();
  await rm(directory, { recursive: true });
}
