import { randomUUID } from "node:crypto";
import { rename as fsRename, rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

export interface AtomicWriteOptions {
  platform?: NodeJS.Platform;
  rename?: (source: string, destination: string) => Promise<void>;
  sleep?: (milliseconds: number) => Promise<void>;
  maxRetryMs?: number;
}

const transientWindowsCodes = new Set(["EPERM", "EACCES", "EBUSY"]);
const retryDelays = [10, 20, 40, 80, 160, 250, 250];

export async function replaceWithRetry(source: string, destination: string, options: AtomicWriteOptions = {}): Promise<void> {
  const platform = options.platform ?? process.platform;
  const rename = options.rename ?? fsRename;
  const sleep = options.sleep ?? delay;
  const maxRetryMs = options.maxRetryMs ?? 750;
  const startedAt = Date.now();
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(source, destination);
      return;
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "";
      if (platform !== "win32" || !transientWindowsCodes.has(code)) throw error;
      const waitMs = retryDelays[attempt];
      if (waitMs === undefined || Date.now() - startedAt + waitMs > maxRetryMs) throw error;
      await sleep(waitMs);
    }
  }
}

export async function atomicWriteText(path: string, content: string, options: AtomicWriteOptions = {}): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, content, "utf8");
  try {
    await replaceWithRetry(temporaryPath, path, options);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}
