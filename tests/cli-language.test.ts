import { expect, test } from "bun:test";
import { join } from "node:path";
import { cliHelp } from "../src/cli-help";
import { commandLanguage } from "../src/command-language";

const root = join(import.meta.dir, "..");

test("explicit command language overrides the locale without treating unrelated words as Arabic", () => {
  expect(commandLanguage({ ORBIT_LANG: "ar", LC_ALL: "en_US.UTF-8" })).toBe("ar");
  expect(commandLanguage({ ORBIT_LANG: "en", LANG: "ar_AE.UTF-8" })).toBe("en");
  expect(commandLanguage({ LC_ALL: "C", LANG: "ar_AE.UTF-8" })).toBe("en");
  expect(commandLanguage({ LANGUAGE: "ar:en" })).toBe("ar");
  expect(commandLanguage({ LANG: "arbitrary" })).toBe("en");
});

test("English and Arabic help keep identical syntax for each platform", () => {
  for (const platform of ["linux", "darwin", "win32"] as const) {
    const syntax = (language: "en" | "ar") => cliHelp(language, platform).match(/^  sbar-orbit .+$/gm);
    expect(syntax("ar")).toEqual(syntax("en"));
    expect(cliHelp("ar", platform)).toContain("التحكم في تطبيقات سطح المكتب");
    expect(cliHelp("en", platform)).not.toContain("session create");
  }
  expect(cliHelp("en", "linux")).toContain("native-open JSON|@FILE|-");
  expect(cliHelp("en", "win32")).not.toContain("native-open");
});

test.skipIf(process.platform === "win32")("the POSIX launcher serves localized help without a running broker", async () => {
  const child = Bun.spawn([join(root, "bin/sbar-orbit"), "--help"], {
    env: { ...process.env, ORBIT_BUN: process.execPath, ORBIT_LANG: "ar" },
    stdout: "pipe",
  });
  const [text, status] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  expect(status).toBe(0);
  expect(text).toContain("افحص متطلبات التثبيت.");
  expect(text).toContain("sbar-orbit preflight");
});

test("redirected CLI errors retain the exact structured English output with Arabic selected", async () => {
  const child = Bun.spawn([process.execPath, join(root, "src/cli.ts"), "native-check", "unexpected"], {
    env: { ...process.env, ORBIT_LANG: "ar", ORBIT_DEBUG: undefined },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  expect(status).toBe(1);
  expect(stdout).toBe("");
  expect(stderr).toBe('{"ok":false,"error":{"code":"INVALID_REQUEST","message":"Use native-check"}}\n');
});

test.skipIf(process.platform === "win32")("an Arabic terminal displays a translated error with the stable identifier", async () => {
  const chunks: Uint8Array[] = [];
  const child = Bun.spawn([join(root, "bin/sbar-orbit"), "native-check", "unexpected"], {
    env: { ...process.env, ORBIT_LANG: "ar", ORBIT_BUN: process.execPath, ORBIT_DEBUG: undefined },
    terminal: {
      cols: 80,
      rows: 24,
      data(_terminal, chunk) { chunks.push(chunk.slice()); },
    },
  });
  expect(await child.exited).toBe(1);
  const text = Buffer.concat(chunks).toString("utf8");
  expect(text).toContain("INVALID_REQUEST");
  expect(text).toContain("استخدم native-check دون وسائط.");
});
