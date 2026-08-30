import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { z } from "zod";

const MutexOwnerSchema = z.object({
  token: z.string().uuid(),
  pid: z.number().int().positive(),
  createdAt: z.string().min(1)
}).strict();

export type MutexOwner = z.infer<typeof MutexOwnerSchema>;

export interface FileMutexOptions {
  timeoutMs?: number;
}

const localQueues = new Map<string, Promise<void>>();

function canonicalPath(path: string): string {
  const absolute = resolve(path);
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

function isBusy(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "SQLITE_BUSY";
}

function enqueue<T>(path: string, operation: () => Promise<T>): Promise<T> {
  const key = canonicalPath(path);
  const previous = localQueues.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(operation);
  const marker = current.then(() => undefined, () => undefined);
  localQueues.set(key, marker);
  return current.finally(() => {
    if (localQueues.get(key) === marker) localQueues.delete(key);
  });
}

async function withSqliteMutex<T>(path: string, operation: () => Promise<T>, timeoutMs: number): Promise<T> {
  await mkdir(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma(`busy_timeout = ${Math.max(1, Math.floor(timeoutMs))}`);
  try {
    db.exec("CREATE TABLE IF NOT EXISTS mutex_owner (id INTEGER PRIMARY KEY CHECK (id = 1), token TEXT NOT NULL, pid INTEGER NOT NULL, created_at TEXT NOT NULL)");
  } catch (error) {
    db.close();
    if (isBusy(error)) throw new Error("file mutex timeout");
    throw error;
  }
  let transactionStarted = false;
  try {
    try {
      db.exec("BEGIN IMMEDIATE");
      transactionStarted = true;
    } catch (error) {
      if (isBusy(error)) throw new Error("file mutex timeout");
      throw error;
    }
    const owner: MutexOwner = { token: randomUUID(), pid: process.pid, createdAt: new Date().toISOString() };
    MutexOwnerSchema.parse(owner);
    db.prepare("INSERT OR REPLACE INTO mutex_owner (id, token, pid, created_at) VALUES (1, @token, @pid, @createdAt)").run(owner);
    return await operation();
  } finally {
    if (transactionStarted) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // The SQLite connection closes below; a failed rollback cannot retain the process lock.
      }
    }
    db.close();
  }
}

export function withFileMutex<T>(path: string, operation: () => Promise<T>, options: FileMutexOptions = {}): Promise<T> {
  return enqueue(path, () => withSqliteMutex(path, operation, options.timeoutMs ?? 10_000));
}
