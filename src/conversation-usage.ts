import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OrbitError } from "./errors";
import { stateDirectory } from "./service";
import { hostConversationId, isCanonicalConversationId } from "./caller";

export type UsageMode = "on" | "off";

/** An adapter preference, not an authorization boundary against same-user programs. */
export class ConversationUsage {
  private enabled = true;
  private readonly path?: string;
  constructor(readonly conversationId = hostConversationId(),
    private readonly root = process.env.ORBIT_USAGE_DIR ?? join(stateDirectory(), "usage")) {
    if (conversationId !== undefined) {
      if (!isCanonicalConversationId(conversationId))
        throw new OrbitError("INVALID_REQUEST", "Conversation ID must contain 1 to 256 well-formed UTF-16 code units without ASCII controls or surrounding whitespace");
      this.path = join(root, `${createHash("sha256").update(conversationId).digest("hex")}.json`);
    }
  }
  async status() {
    let enabled = this.enabled;
    if (this.path) {
      try {
        const value: unknown = JSON.parse(await readFile(this.path, "utf8"));
        if (!value || typeof value !== "object" || !("enabled" in value) || typeof value.enabled !== "boolean")
          throw new Error("Invalid usage state");
        enabled = value.enabled;
      } catch (error) {
        if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT"))
          throw new OrbitError("USAGE_STATE_INVALID", "Cannot read conversation usage state; set usage on or off explicitly to repair it");
      }
    }
    return { enabled, scope: this.path ? "conversation" : "connection", ...(this.conversationId ? { conversationId: this.conversationId } : {}) };
  }
  async set(mode: UsageMode) {
    if (mode !== "on" && mode !== "off") throw new OrbitError("INVALID_REQUEST", "Use usage on, off or status");
    if (this.path) {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const temporary = `${this.path}.${crypto.randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify({ enabled: mode === "on" }), { mode: 0o600, flag: "wx" });
        await rename(temporary, this.path);
      } finally { await rm(temporary, { force: true }); }
    } else this.enabled = mode === "on";
    return this.status();
  }
  /** Watch only while a cancellable operation is active. Never overlap state reads. */
  async whileEnabled<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    await this.assertEnabled();
    const controller = new AbortController();
    let done = false, pending: Promise<void> | undefined;
    const poll = () => {
      pending = this.assertEnabled().then(() => {
        if (!done) timer = setTimeout(poll, 50);
      }, error => controller.abort(error));
    };
    let timer = setTimeout(poll, 50);
    try {
      return await run(controller.signal);
    } finally {
      done = true;
      clearTimeout(timer);
      await pending;
      // A denial observed during the request wins over success and transport errors.
      controller.signal.throwIfAborted();
    }
  }
  async assertEnabled() {
    if (!(await this.status()).enabled)
      throw new OrbitError("ORBIT_DISABLED", "Orbit is disabled for this conversation. Re-enable only at the user's explicit request. Do not switch adapters or scopes to bypass it.");
  }
}
