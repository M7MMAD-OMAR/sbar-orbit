import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { executeProviderResponse } from "./provider-turn";

type Claim = Parameters<typeof executeProviderResponse>[3];
type RemoteBinding = Parameters<Claim>[0];
type Binding = Readonly<Omit<RemoteBinding, "provider"> & { provider: RemoteBinding["provider"] | "local" }>;

/** Standard local host entry point. No fallback to an in-memory claim. */
export function executeStoredResponse(root: string, turn: Parameters<typeof executeProviderResponse>[0],
  provider: RemoteBinding["provider"], response: unknown, approve: Parameters<typeof executeProviderResponse>[4]) {
  const claim = claimForTurn(root, { provider, requestId: turn.requestId });
  return executeProviderResponse(turn, provider, response, claim, approve);
}

const schema = `CREATE TABLE claims (
  request_hash TEXT PRIMARY KEY NOT NULL,
  call_hash TEXT UNIQUE NOT NULL,
  response_hash TEXT UNIQUE NOT NULL
) WITHOUT ROWID`;

function checked(path: string, directory: boolean) {
  const info = lstatSync(path);
  if (realpathSync(path) !== path || (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)
      || (process.platform !== "win32" && (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)))
    throw new Error("Unsafe provider claim storage");
}

function open(root: string) {
  checked(root, true);
  const file = join(root, "claims.sqlite");
  checked(file, false);
  return new Database(file, { readwrite: true, create: false });
}

/** Provision once, never as recovery from missing or damaged state. */
export function initializeProviderClaims(root: string) {
  checked(dirname(root), true);
  mkdirSync(root, { mode: 0o700 });
  checked(root, true);
  closeSync(openSync(join(root, "claims.sqlite"), "wx", 0o600));
  const db = open(root);
  try {
    db.exec("PRAGMA synchronous = EXTRA");
    db.exec(schema);
  } finally { db.close(); }
}

const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** Pin the host request, not just the IDs supplied by a model endpoint. */
export function claimForTurn(root: string, expected: Pick<Binding, "provider" | "requestId">): (binding: Binding) => Promise<boolean> {
  const { provider, requestId } = expected;
  return async binding => {
    if (binding.provider !== provider || binding.requestId !== requestId) return false;
    const db = open(root);
    try {
      // Never wait in the owner event loop for another writer or dispatch on an I/O error.
      db.exec("PRAGMA busy_timeout = 0; PRAGMA synchronous = EXTRA");
      const table = db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'claims'").get();
      if ((table as { sql?: string } | null)?.sql !== schema) throw new Error("Invalid provider claim storage");
      const claim = db.query(`INSERT INTO claims (request_hash, call_hash, response_hash)
        VALUES (?, ?, ?) ON CONFLICT DO NOTHING`);
      return claim.run(hash("request", requestId), hash(provider, "call", binding.callId),
        hash(provider, "response", binding.responseId)).changes === 1;
    } finally { db.close(); }
  };
}
