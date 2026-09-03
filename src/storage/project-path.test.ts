import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ProjectPathIntegrityError,
  atomicWriteProjectText,
  ensureProjectDirectory,
  listProjectDirectory,
  readOptionalProjectDirectory,
  readProjectDirectory,
  readOptionalProjectText,
  readProjectText,
  withProjectFileMutex
} from "./project-path.js";

async function directoryLink(target: string, path: string): Promise<void> {
  await symlink(target, path, process.platform === "win32" ? "junction" : "dir");
}

describe("root-bound project path primitives", () => {
  it("creates missing directories one level at a time and verifies the final content hash", async () => {
    const root = await mkdtemp(join(tmpdir(), "project-path-write-"));
    try {
      const written = await atomicWriteProjectText({
        projectRoot: root,
        pointer: "research/claims/claim_demand.md",
        content: "bounded claim\n",
        maxBytes: 1024
      });
      expect(written).toMatchObject({ pointer: "research/claims/claim_demand.md", contentHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
      expect(await readProjectText({ projectRoot: root, pointer: written.pointer, maxBytes: 1024 })).toBe("bounded claim\n");
      expect((await listProjectDirectory({ projectRoot: root, pointer: "research/claims" })).map((entry) => entry.name)).toEqual(["claim_demand.md"]);
      await expect(readOptionalProjectText({ projectRoot: root, pointer: "research/claims/missing.md", maxBytes: 1024 })).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a static directory junction before any external write or mutex database creation", async () => {
    const root = await mkdtemp(join(tmpdir(), "project-path-junction-root-"));
    const outside = await mkdtemp(join(tmpdir(), "project-path-junction-outside-"));
    try {
      await directoryLink(outside, join(root, "research"));
      await expect(atomicWriteProjectText({ projectRoot: root, pointer: "research/claims/claim.md", content: "must not escape", maxBytes: 1024 }))
        .rejects.toBeInstanceOf(ProjectPathIntegrityError);
      await expect(withProjectFileMutex(root, "research/mutexes/state.sqlite", async () => undefined))
        .rejects.toBeInstanceOf(ProjectPathIntegrityError);
      expect(await readdir(outside)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("fails closed when required or optional directory reads encounter an empty junction", async () => {
    const root = await mkdtemp(join(tmpdir(), "project-path-read-junction-root-"));
    const outside = await mkdtemp(join(tmpdir(), "project-path-read-junction-outside-"));
    try {
      await directoryLink(outside, join(root, "research"));
      await expect(readProjectDirectory({ projectRoot: root, pointer: "research" }))
        .rejects.toBeInstanceOf(ProjectPathIntegrityError);
      await expect(readOptionalProjectDirectory({ projectRoot: root, pointer: "research" }))
        .rejects.toBeInstanceOf(ProjectPathIntegrityError);
      expect(await readdir(outside)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("fails closed when an opened optional directory is renamed during enumeration and releases its handle", async () => {
    const root = await mkdtemp(join(tmpdir(), "project-path-read-rename-root-"));
    const directory = join(root, "research");
    const moved = join(root, "research-moved");
    try {
      await mkdir(directory);
      await Promise.all(Array.from({ length: 2_000 }, (_, index) => writeFile(join(directory, `entry-${index}.txt`), "x", "utf8")));
      const exerciseRenameBarrier = async (reader: (onDirectoryOpened: () => Promise<void>) => Promise<unknown>) => {
        let opened!: () => void;
        const directoryOpened = new Promise<void>((resolve) => { opened = resolve; });
        let release!: () => void;
        const renamed = new Promise<void>((resolve) => { release = resolve; });
        const reading = reader(async () => {
          opened();
          await renamed;
        });
        await directoryOpened;
        await rename(directory, moved);
        release();
        await expect(reading).rejects.toBeInstanceOf(ProjectPathIntegrityError);
        await rename(moved, directory);
      };

      await exerciseRenameBarrier((onDirectoryOpened) => readOptionalProjectDirectory({ projectRoot: root, pointer: "research", maxEntries: 2_001, onDirectoryOpened }));
      await exerciseRenameBarrier((onDirectoryOpened) => readProjectDirectory({ projectRoot: root, pointer: "research", maxEntries: 2_001, onDirectoryOpened }));
      await expect(readProjectDirectory({ projectRoot: root, pointer: "research", maxEntries: 2_001 })).resolves.toHaveLength(2_000);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects an existing target symlink and preserves the external file", async () => {
    const root = await mkdtemp(join(tmpdir(), "project-path-target-root-"));
    const outside = await mkdtemp(join(tmpdir(), "project-path-target-outside-"));
    try {
      await ensureProjectDirectory({ projectRoot: root, pointer: "candidates" });
      const externalFile = join(outside, "state.json");
      await writeFile(externalFile, "outside-state", "utf8");
      await symlink(externalFile, join(root, "candidates", "state.json"), "file");
      await expect(atomicWriteProjectText({ projectRoot: root, pointer: "candidates/state.json", content: "replacement", maxBytes: 1024 }))
        .rejects.toBeInstanceOf(ProjectPathIntegrityError);
      expect(await readFile(externalFile, "utf8")).toBe("outside-state");
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("rejects oversized content and unsafe or root pointers", async () => {
    const root = await mkdtemp(join(tmpdir(), "project-path-invalid-"));
    try {
      await expect(atomicWriteProjectText({ projectRoot: root, pointer: "../outside.txt", content: "x", maxBytes: 1 })).rejects.toBeInstanceOf(ProjectPathIntegrityError);
      await expect(atomicWriteProjectText({ projectRoot: root, pointer: "state.txt", content: "xx", maxBytes: 1 })).rejects.toMatchObject({ code: "PROJECT_PATH_INTEGRITY_FAILED" });
      await expect(ensureProjectDirectory({ projectRoot: root, pointer: "." })).rejects.toBeInstanceOf(ProjectPathIntegrityError);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
