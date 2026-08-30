import { randomUUID } from "node:crypto";
import { link, mkdir, open, readFile, rm, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

const MutexRecordSchema = z.object({
  token: z.string().uuid(),
  pid: z.number().int().positive(),
  createdAt: z.string().min(1)
}).strict();

export type MutexRecord = z.infer<typeof MutexRecordSchema>;

export interface FileMutexOptions {
  timeoutMs?: number;
  pollMs?: number;
}

async function readMutex(path: string): Promise<MutexRecord | undefined> {
  try {
    return MutexRecordSchema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    return undefined;
  }
}

function ownerIsAlive(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && ["ESRCH", "EINVAL", "ENOENT"].includes(String(error.code)));
  }
}

async function releaseMutex(path: string, token: string): Promise<void> {
  const current = await readMutex(path);
  if (current?.token === token) await rm(path, { force: true });
}

export async function withFileMutex<T>(path: string, operation: () => Promise<T>, options: FileMutexOptions = {}): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const pollMs = options.pollMs ?? 10;
  await mkdir(dirname(path), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let token = "";
  let acquired = false;
  while (!acquired) {
    token = randomUUID();
    const temporaryPath = `${path}.${token}.tmp`;
    let temporaryHandle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      temporaryHandle = await open(temporaryPath, "wx");
      const record: MutexRecord = { token, pid: process.pid, createdAt: new Date().toISOString() };
      await temporaryHandle.writeFile(`${JSON.stringify(record)}\n`, "utf8");
      await temporaryHandle.close();
      temporaryHandle = undefined;
      await link(temporaryPath, path);
      await unlink(temporaryPath);
      acquired = true;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      const current = await readMutex(path);
      if (current && !ownerIsAlive(current.pid)) {
        const confirmed = await readMutex(path);
        if (confirmed?.token === current.token) await rm(path, { force: true });
      }
      if (Date.now() >= deadline) throw new Error(`file mutex timeout for ${path}`);
      await delay(pollMs);
    } finally {
      await temporaryHandle?.close();
      await rm(temporaryPath, { force: true });
    }
  }
  try {
    return await operation();
  } finally {
    await releaseMutex(path, token);
  }
}
