import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withFileMutex } from "./file-mutex.js";

describe("cross-process file mutex", () => {
  it("recovers a mutex whose recorded owner is not alive", async () => {
    const root = await mkdtemp(join(tmpdir(), "file-mutex-stale-"));
    const path = join(root, "resource.mutex");
    try {
      await mkdir(root, { recursive: true });
      await writeFile(path, JSON.stringify({ token: "00000000-0000-4000-8000-000000000001", pid: process.pid + 999999, createdAt: "2020-01-01T00:00:00Z" }));
      await expect(withFileMutex(path, async () => "recovered")).resolves.toBe("recovered");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not reclaim an old mutex owned by a live process", async () => {
    const root = await mkdtemp(join(tmpdir(), "file-mutex-live-"));
    const path = join(root, "resource.mutex");
    try {
      await writeFile(path, JSON.stringify({ token: "00000000-0000-4000-8000-000000000002", pid: process.pid, createdAt: "2020-01-01T00:00:00Z" }));
      await expect(withFileMutex(path, async () => "should-not-run", { timeoutMs: 30, pollMs: 5 })).rejects.toThrow(/mutex|lock|timeout/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
