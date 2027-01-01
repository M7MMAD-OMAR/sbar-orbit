import { expect, test } from "bun:test";
import { dirname, resolve } from "node:path";

const project = resolve(import.meta.dir, "..");
const guides = ["README.md", "agent-install.md", "cli.md", "connectors.md",
  "desktop-only.md", "support-tiers.md", "updates.md", "diagnostics.md"];

test("each maintained Arabic guide links to its English counterpart and existing local documents", async () => {
  const published = [...new Bun.Glob("*.md").scanSync({ cwd: resolve(project, "docs/ar") })];
  expect(published).toEqual(expect.arrayContaining(guides));
  for (const name of published) {
    const english = await Bun.file(resolve(project, "docs", name)).text();
    const arabicPath = resolve(project, "docs/ar", name);
    const arabic = await Bun.file(arabicPath).text();
    expect(english, name).toContain(`[العربية](ar/${name})`);
    expect(arabic, name).toContain(`[English](../${name})`);
    for (const [, target] of arabic.matchAll(/\]\(([^\s)#]+)(?:#[^)]*)?\)/g)) {
      if (!target || /^(?:[a-z][a-z\d+.-]*:|\/)/i.test(target)) continue;
      expect(await Bun.file(resolve(dirname(arabicPath), target)).exists(), `${name}: ${target}`).toBe(true);
    }
  }
});
