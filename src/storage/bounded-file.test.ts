import { appendFile, mkdir, mkdtemp, rename, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readBoundedProjectText, withBoundedProjectFileHandle } from "./bounded-file.js";

describe("handle-based bounded project files", () => {
  it("reads from one bounded handle and rejects lexical escape or oversized sparse files", async () => {
    const root = await mkdtemp(join(tmpdir(), "bounded-file-basic-"));
    try {
      await mkdir(join(root, "data"));
      await writeFile(join(root, "data", "ok.txt"), "bounded text", "utf8");
      expect(await readBoundedProjectText({ projectRoot: root, pointer: "data/ok.txt", maxBytes: 64 })).toBe("bounded text");
      await expect(readBoundedProjectText({ projectRoot: root, pointer: "../outside.txt", maxBytes: 64 })).rejects.toMatchObject({ code: "POINTER_ESCAPE" });
      await truncate(join(root, "data", "ok.txt"), 65);
      await expect(readBoundedProjectText({ projectRoot: root, pointer: "data/ok.txt", maxBytes: 64 })).rejects.toMatchObject({ code: "INTEGRITY_CHECK_FAILED", pointer: "data/ok.txt" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a path replacement while the original handle is open", async () => {
    const root = await mkdtemp(join(tmpdir(), "bounded-file-replace-"));
    try {
      const path = join(root, "state.json");
      const moved = join(root, "state.old.json");
      await writeFile(path, "original", "utf8");
      await expect(withBoundedProjectFileHandle({ projectRoot: root, pointer: "state.json", maxBytes: 64 }, async ({ handle }) => {
        await rename(path, moved);
        await writeFile(path, "replacement", "utf8");
        return handle.readFile();
      })).rejects.toMatchObject({ code: "INTEGRITY_CHECK_FAILED", pointer: "state.json" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects post-open expansion even when the final size stays below the byte limit", async () => {
    const root = await mkdtemp(join(tmpdir(), "bounded-file-expand-"));
    try {
      const path = join(root, "state.json");
      await writeFile(path, "small", "utf8");
      await expect(withBoundedProjectFileHandle({ projectRoot: root, pointer: "state.json", maxBytes: 64 }, async ({ handle }) => {
        await appendFile(path, "-expanded", "utf8");
        return handle.readFile();
      })).rejects.toMatchObject({ code: "INTEGRITY_CHECK_FAILED", pointer: "state.json" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects an in-place same-size overwrite while the handle is open", async () => {
    const root = await mkdtemp(join(tmpdir(), "bounded-file-overwrite-"));
    try {
      const path = join(root, "state.json");
      await writeFile(path, "original", "utf8");
      await expect(withBoundedProjectFileHandle({ projectRoot: root, pointer: "state.json", maxBytes: 64 }, async ({ handle }) => {
        await writeFile(path, "changed!", "utf8");
        return handle.readFile();
      })).rejects.toMatchObject({ code: "INTEGRITY_CHECK_FAILED", pointer: "state.json" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects file symlinks and out-of-root targets when the platform permits creating them", async () => {
    const root = await mkdtemp(join(tmpdir(), "bounded-file-symlink-"));
    const outside = join(await mkdtemp(join(tmpdir(), "bounded-file-outside-")), "outside.txt");
    try {
      await writeFile(outside, "outside", "utf8");
      const link = join(root, "linked.txt");
      try {
        await symlink(outside, link, "file");
      } catch (error) {
        if (["EPERM", "EACCES", "ENOSYS"].includes((error as NodeJS.ErrnoException).code ?? "")) return;
        throw error;
      }
      await expect(readBoundedProjectText({ projectRoot: root, pointer: "linked.txt", maxBytes: 64 })).rejects.toMatchObject({ code: "INTEGRITY_CHECK_FAILED", pointer: "linked.txt" });
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(join(outside, ".."), { recursive: true, force: true });
    }
  });
});
