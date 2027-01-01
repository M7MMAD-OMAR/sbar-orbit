import { expect, test } from "bun:test";
import { join } from "node:path";

(process.platform === "linux" ? test : test.skip)("pre-map handshake refuses failed, expired, cancelled and substituted executable releases", async () => {
  const child = Bun.spawn(["/usr/bin/python3", join(import.meta.dir, "native_opening_gate_test.py")], { stdout: "pipe", stderr: "pipe" });
  const [output, error, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect({ code, output }, error).toEqual({ code: 0, output: "" });
  expect(error).toContain("Ran 20 tests");
  expect(error).toContain("OK");
}, 45_000);
