import { expect, test } from "bun:test";
import { join } from "node:path";

(process.platform === "linux" ? test : test.skip)("capture UVs align complete client geometry only in the exact window export", async () => {
  const child = Bun.spawn(["/usr/bin/python3", join(import.meta.dir, "native_capture_uv_test.py")], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect({ out, err, code }).toMatchObject({ out: "", code: 0 });
  expect(err).toContain("OK");
}, 75_000);
