import { expect, test } from "bun:test";
import { join } from "node:path";

(process.platform === "linux" ? test : test.skip)("pre-map opening binds only fresh exact scopes and preserves owner windows", async () => {
  const child = Bun.spawn(["/usr/bin/python3", join(import.meta.dir, "native_opening_premap_test.py")], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect({ out, code }, err).toEqual({ out: "", code: 0 });
  expect(err).toContain("Ran 26 tests");
  expect(err).toContain("OK");
  expect(err).not.toContain("skipped=");
}, 45_000);
