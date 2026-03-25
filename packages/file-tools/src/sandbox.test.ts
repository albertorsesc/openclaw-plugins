import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resolveReadPath,
  resolveSandboxedPath,
  resolveWritePath,
  verifyRealPath,
} from "./sandbox.js";

describe("sandbox", () => {
  let rootDir: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-file-tools-sandbox-"));
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  describe("resolveSandboxedPath", () => {
    it("resolves a valid relative path", async () => {
      const resolved = await resolveSandboxedPath("src/index.ts", rootDir);
      expect(resolved).toBe(path.resolve(rootDir, "src/index.ts"));
    });

    it("resolves a simple filename", async () => {
      const resolved = await resolveSandboxedPath("file.txt", rootDir);
      expect(resolved).toBe(path.resolve(rootDir, "file.txt"));
    });

    it("trims whitespace from path", async () => {
      const resolved = await resolveSandboxedPath("  file.txt  ", rootDir);
      expect(resolved).toBe(path.resolve(rootDir, "file.txt"));
    });

    it("throws on absolute path", async () => {
      await expect(resolveSandboxedPath("/etc/passwd", rootDir)).rejects.toThrow(
        "absolute paths are not allowed",
      );
    });

    it("throws on path traversal with ../", async () => {
      await expect(resolveSandboxedPath("../escape", rootDir)).rejects.toThrow(
        "path escapes the workspace root",
      );
    });

    it("throws on nested path traversal", async () => {
      await expect(resolveSandboxedPath("foo/../../escape", rootDir)).rejects.toThrow(
        "path escapes the workspace root",
      );
    });

    it("throws on empty string", async () => {
      await expect(resolveSandboxedPath("", rootDir)).rejects.toThrow("path is required");
    });

    it("throws on whitespace-only string", async () => {
      await expect(resolveSandboxedPath("   ", rootDir)).rejects.toThrow("path is required");
    });

    it("throws on deep path traversal (../../../etc/passwd)", async () => {
      await expect(resolveSandboxedPath("../../../etc/passwd", rootDir)).rejects.toThrow(
        "path escapes the workspace root",
      );
    });
  });

  describe("verifyRealPath", () => {
    it("passes for a file within root", async () => {
      const filePath = path.join(rootDir, "real-file.txt");
      await fs.writeFile(filePath, "content");
      await expect(verifyRealPath(filePath, rootDir)).resolves.toBeUndefined();
    });

    it("throws for a symlink pointing outside root", async () => {
      const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-sandbox-outside-"));
      try {
        const outsideFile = path.join(outsideDir, "secret.txt");
        await fs.writeFile(outsideFile, "secret");

        const symlinkPath = path.join(rootDir, "escape-link");
        await fs.symlink(outsideFile, symlinkPath);

        await expect(verifyRealPath(symlinkPath, rootDir)).rejects.toThrow(
          "outside the workspace root (symlink escape)",
        );
      } finally {
        await fs.rm(outsideDir, { recursive: true, force: true });
      }
    });

    it("does not throw for a non-existent file (write scenario)", async () => {
      const filePath = path.join(rootDir, "does-not-exist.txt");
      await expect(verifyRealPath(filePath, rootDir)).resolves.toBeUndefined();
    });
  });

  describe("resolveReadPath", () => {
    it("resolves and verifies a valid file", async () => {
      const filePath = path.join(rootDir, "readable.txt");
      await fs.writeFile(filePath, "hello");
      const resolved = await resolveReadPath("readable.txt", rootDir);
      expect(resolved).toBe(filePath);
    });

    it("throws on path traversal", async () => {
      await expect(resolveReadPath("../escape.txt", rootDir)).rejects.toThrow(
        "path escapes the workspace root",
      );
    });

    it("throws on symlink escape", async () => {
      const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-sandbox-read-"));
      try {
        const outsideFile = path.join(outsideDir, "secret.txt");
        await fs.writeFile(outsideFile, "secret");

        const symlinkPath = path.join(rootDir, "bad-link");
        await fs.symlink(outsideFile, symlinkPath);

        await expect(resolveReadPath("bad-link", rootDir)).rejects.toThrow(
          "outside the workspace root (symlink escape)",
        );
      } finally {
        await fs.rm(outsideDir, { recursive: true, force: true });
      }
    });

    it("throws on absolute path", async () => {
      await expect(resolveReadPath("/etc/passwd", rootDir)).rejects.toThrow(
        "absolute paths are not allowed",
      );
    });
  });

  describe("resolveWritePath", () => {
    it("resolves a valid write path", async () => {
      const resolved = await resolveWritePath("output.txt", rootDir);
      expect(resolved).toBe(path.resolve(rootDir, "output.txt"));
    });

    it("resolves when parent directory does not exist yet", async () => {
      const resolved = await resolveWritePath("new/nested/file.txt", rootDir);
      expect(resolved).toBe(path.resolve(rootDir, "new/nested/file.txt"));
    });

    it("throws when parent directory is a symlink pointing outside root", async () => {
      const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-sandbox-write-"));
      try {
        const symlinkDir = path.join(rootDir, "linked-dir");
        await fs.symlink(outsideDir, symlinkDir);

        await expect(resolveWritePath("linked-dir/file.txt", rootDir)).rejects.toThrow(
          "outside the workspace root (symlink escape)",
        );
      } finally {
        await fs.rm(outsideDir, { recursive: true, force: true });
      }
    });

    it("throws on path traversal", async () => {
      await expect(resolveWritePath("../../etc/passwd", rootDir)).rejects.toThrow(
        "path escapes the workspace root",
      );
    });
  });
});
