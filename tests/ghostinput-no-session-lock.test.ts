import { expect, test } from "bun:test";
import { join } from "node:path";

// Hyprland 0.57 owns CScreenshareSession through a unique pointer, so weak lock() asserts
// and aborts the compositor (9 Nov 2026 crash). The plugin must read it with get().
test("ghostinput never locks the screenshare session weak pointer", async () => {
  const source = await Bun.file(join(import.meta.dir, "..", "experiments", "ghost-cursor", "plugin", "ghostinput.cpp")).text();
  expect(source).not.toMatch(/m_session\s*\.\s*lock\s*\(/);
  expect(source).toMatch(/m_session\s*\.\s*get\s*\(/);
});
