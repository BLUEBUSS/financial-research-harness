import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { withFileMutex } from "./file-mutex.js";

async function waitForOutput(child: ReturnType<typeof spawn>, expected: string): Promise<void> {
  let output = "";
  await new Promise<void>((resolve, reject) => {
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes(expected)) resolve();
    });
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`child exited before output: ${code}`)));
  });
}

function childHoldingMutex(path: string, holdMs: number): ReturnType<typeof spawn> {
  const moduleUrl = pathToFileURL(join(process.cwd(), "src", "storage", "file-mutex.ts")).href;
  const script = `import { withFileMutex } from ${JSON.stringify(moduleUrl)}; await withFileMutex(${JSON.stringify(path)}, async () => { console.log("locked"); await new Promise(resolve => setTimeout(resolve, ${holdMs})); });`;
  return spawn(process.execPath, ["--import", "tsx/esm", "--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "pipe"] });
}

describe("cross-process SQLite file mutex", () => {
  it("serializes concurrent operations in one Node process without overlap", async () => {
    const root = await mkdtemp(join(tmpdir(), "file-mutex-queue-"));
    const path = join(root, "resource.mutex");
    const events: string[] = [];
    try {
      await Promise.all([
        withFileMutex(path, async () => { events.push("a:start"); await delay(40); events.push("a:end"); }),
        withFileMutex(path, async () => { events.push("b:start"); await delay(10); events.push("b:end"); })
      ]);
      expect(events).toEqual(["a:start", "a:end", "b:start", "b:end"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("waits across processes, times out with stable text, and recovers after the owner is killed", async () => {
    const root = await mkdtemp(join(tmpdir(), "file-mutex-child-"));
    const path = join(root, "resource.mutex");
    const child = childHoldingMutex(path, 10_000);
    try {
      await waitForOutput(child, "locked");
      await expect(withFileMutex(path, async () => "unreachable", { timeoutMs: 40 })).rejects.toThrow("file mutex timeout");
      child.kill();
      await new Promise<void>((resolve) => child.once("exit", () => resolve()));
      await expect(withFileMutex(path, async () => "recovered")).resolves.toBe("recovered");
    } finally {
      child.kill();
      await rm(root, { recursive: true, force: true });
    }
  }, 15_000);

  it("releases the SQLite transaction after an operation error", async () => {
    const root = await mkdtemp(join(tmpdir(), "file-mutex-error-"));
    const path = join(root, "resource.mutex");
    try {
      await expect(withFileMutex(path, async () => { throw new Error("operation failed"); })).rejects.toThrow("operation failed");
      await expect(withFileMutex(path, async () => "available")).resolves.toBe("available");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
