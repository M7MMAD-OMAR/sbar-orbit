import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimForTurn, initializeProviderClaims } from "../src/provider-claims";

const original = { provider: "openai", callId: "call_private", responseId: "resp_private", requestId: crypto.randomUUID() } as const;
async function fixture(run: (root: string, file: string) => Promise<void>) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "orbit-claims-"));
  try {
    const root = join(dir, "store");
    initializeProviderClaims(root);
    await run(root, join(root, "claims.sqlite"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("provider claims are atomic across all keys, scoped to provider except host request", () => fixture(async (root, file) => {
  const claim = claimForTurn(root, original);
  expect(await claim({ ...original, provider: "anthropic" })).toBe(false);
  expect(await claim({ ...original, requestId: crypto.randomUUID() })).toBe(false);
  expect(await claim(original)).toBe(true);
  expect(await claim({ ...original, callId: "new", responseId: "new" })).toBe(false);
  const fresh = { ...original, requestId: crypto.randomUUID() };
  expect(await claimForTurn(root, fresh)({ ...fresh, responseId: "new" })).toBe(false);
  expect(await claimForTurn(root, fresh)({ ...fresh, callId: "new" })).toBe(false);
  expect(await claimForTurn(root, fresh)({ ...fresh, callId: "new", responseId: "new" })).toBe(true);
  const other = { ...original, provider: "anthropic", requestId: crypto.randomUUID() } as const;
  expect(await claimForTurn(root, other)(other)).toBe(true);
  for (const value of [original.requestId, original.callId, original.responseId])
    expect(readFileSync(file).includes(value)).toBe(false);
  expect(() => initializeProviderClaims(root)).toThrow();
}));

test("shared, truncated and missing storage cannot silently reset claims", () => fixture(async (root, file) => {
  const claim = claimForTurn(root, original);
  expect(await claim(original)).toBe(true);
  if (process.platform !== "win32") {
    chmodSync(file, 0o644);
    await expect(claim(original)).rejects.toThrow("Unsafe");
    chmodSync(file, 0o600);
  }
  truncateSync(file);
  await expect(claim(original)).rejects.toThrow("Invalid");
  unlinkSync(file);
  await expect(claim(original)).rejects.toThrow();
}));

test("one writer wins across processes and a restarted host cannot reclaim", () => fixture(async root => {
  const code = [
    'import { claimForTurn } from "./src/provider-claims";',
    `const binding = { ...${JSON.stringify(original)}, requestId: crypto.randomUUID() };`,
    'console.log("ready"); await Bun.stdin.text();',
    `try { console.log(await claimForTurn(${JSON.stringify(root)}, binding)(binding)); }`,
    'catch (e) { if (e.code !== "SQLITE_BUSY") throw e; console.log("busy"); }',
  ].join("\n");
  async function race(count: number) {
    const workers = Array.from({ length: count }, () => Bun.spawn([process.execPath, "-e", code],
      { stdin: "pipe", stdout: "pipe", stderr: "pipe" }));
    const readers = workers.map(child => child.stdout.getReader());
    const ready = await Promise.all(readers.map(reader => reader.read()));
    for (const child of workers) child.stdin.end();
    const results = await Promise.all(workers.map(async (child, i) => {
      if (await child.exited !== 0) throw new Error(await new Response(child.stderr).text());
      expect(new TextDecoder().decode(ready[i]?.value).trim()).toBe("ready");
      return new TextDecoder().decode((await readers[i]!.read()).value).trim();
    }));
    return results;
  }
  const results = await race(3);
  expect(results.filter(result => result === "true")).toHaveLength(1);
  expect(results.every(result => ["true", "false", "busy"].includes(result))).toBe(true);
  expect(await race(1)).toEqual(["false"]);
}), 15000);
