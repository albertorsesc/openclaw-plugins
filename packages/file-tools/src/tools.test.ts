import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createFileEditTool,
  createFileGlobTool,
  createFileGrepTool,
  createFileReadTool,
  createFileWriteTool,
} from "./tools.js";
import type { ToolConfig } from "./tools.js";

function makeCfg(rootDir: string, maxOutputBytes = 524_288, maxEditBytes?: number): ToolConfig {
  return { rootDir, maxOutputBytes, maxEditBytes };
}

function textContent(result: unknown, index = 0): string {
  const content = (result as { content?: Array<{ type?: string; text?: string }> } | undefined)
    ?.content;
  const entry = content?.[index];
  return entry?.type === "text" ? (entry.text ?? "") : "";
}

function details(result: unknown): Record<string, unknown> {
  return (result as { details?: Record<string, unknown> } | undefined)?.details ?? {};
}

describe("file tools", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-file-tools-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  // -------------------------------------------------------------------------
  // file_read
  // -------------------------------------------------------------------------
  describe("file_read", () => {
    it("reads an existing file with numbered lines", async () => {
      await fs.writeFile(path.join(tmpDir, "hello.txt"), "line one\nline two\nline three");
      const tool = createFileReadTool(makeCfg(tmpDir));
      const result = await tool.execute("r1", { path: "hello.txt" });

      const text = textContent(result);
      expect(text).toContain("line one");
      expect(text).toContain("line two");
      expect(text).toContain("line three");
      // Line numbers are present
      expect(text).toMatch(/\d+\t/);
      expect(details(result)).toMatchObject({
        totalLines: 3,
        linesReturned: 3,
        startLine: 1,
      });
    });

    it("respects offset and limit", async () => {
      const lines = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n");
      await fs.writeFile(path.join(tmpDir, "lines.txt"), lines);
      const tool = createFileReadTool(makeCfg(tmpDir));
      const result = await tool.execute("r2", { path: "lines.txt", offset: 3, limit: 2 });

      const text = textContent(result);
      expect(text).toContain("line 3");
      expect(text).toContain("line 4");
      expect(text).not.toContain("line 2");
      expect(text).not.toContain("line 5");
      expect(details(result)).toMatchObject({
        totalLines: 10,
        linesReturned: 2,
        startLine: 3,
      });
    });

    it("truncates output when exceeding maxOutputBytes", async () => {
      const bigContent = "x".repeat(2000) + "\n";
      await fs.writeFile(path.join(tmpDir, "big.txt"), bigContent);
      const tool = createFileReadTool(makeCfg(tmpDir, 200));
      const result = await tool.execute("r3", { path: "big.txt" });

      const text = textContent(result);
      expect(text).toContain("[output truncated]");
    });

    it("throws for non-existent file", async () => {
      const tool = createFileReadTool(makeCfg(tmpDir));
      await expect(tool.execute("r4", { path: "nope.txt" })).rejects.toThrow();
    });

    it("throws on path traversal", async () => {
      const tool = createFileReadTool(makeCfg(tmpDir));
      await expect(tool.execute("r5", { path: "../escape.txt" })).rejects.toThrow(
        "path escapes the workspace root",
      );
    });

    it("throws on absolute path", async () => {
      const tool = createFileReadTool(makeCfg(tmpDir));
      await expect(tool.execute("r6", { path: "/etc/passwd" })).rejects.toThrow(
        "absolute paths are not allowed",
      );
    });

    it("rejects binary files by extension", async () => {
      await fs.writeFile(path.join(tmpDir, "image.png"), "fake png");
      const tool = createFileReadTool(makeCfg(tmpDir));
      await expect(tool.execute("r7", { path: "image.png" })).rejects.toThrow(
        "Cannot read binary file",
      );
    });

    it("rejects files with null bytes", async () => {
      const buf = Buffer.from([0x48, 0x65, 0x6c, 0x00, 0x6f]);
      await fs.writeFile(path.join(tmpDir, "data.dat"), buf);
      const tool = createFileReadTool(makeCfg(tmpDir));
      await expect(tool.execute("r8", { path: "data.dat" })).rejects.toThrow(
        "Cannot read binary file",
      );
    });

    it("reads an empty file successfully", async () => {
      await fs.writeFile(path.join(tmpDir, "empty.txt"), "");
      const tool = createFileReadTool(makeCfg(tmpDir));
      const result = await tool.execute("r9", { path: "empty.txt" });

      const text = textContent(result);
      expect(text).toMatch(/1\t/);
      expect(details(result)).toMatchObject({
        totalLines: 1,
        linesReturned: 1,
        startLine: 1,
      });
    });

    it("handles a large file correctly", async () => {
      const lines = Array.from({ length: 10_000 }, (_, i) => `line ${i + 1}`).join("\n");
      await fs.writeFile(path.join(tmpDir, "large.txt"), lines);
      const tool = createFileReadTool(makeCfg(tmpDir, 10 * 1024 * 1024));
      const result = await tool.execute("r10", { path: "large.txt" });

      expect(details(result)).toMatchObject({
        totalLines: 10_000,
        linesReturned: 10_000,
        startLine: 1,
      });
    });
  });

  // -------------------------------------------------------------------------
  // file_write
  // -------------------------------------------------------------------------
  describe("file_write", () => {
    it("creates a new file and returns byte/line count", async () => {
      const tool = createFileWriteTool(makeCfg(tmpDir));
      const result = await tool.execute("w1", {
        path: "new-file.txt",
        content: "hello world",
      });

      const text = textContent(result);
      expect(text).toContain("11 bytes");
      expect(text).toContain("1 lines");

      const written = await fs.readFile(path.join(tmpDir, "new-file.txt"), "utf-8");
      expect(written).toBe("hello world");
    });

    it("creates parent directories for nested path", async () => {
      const tool = createFileWriteTool(makeCfg(tmpDir));
      await tool.execute("w2", {
        path: "deep/nested/dir/file.txt",
        content: "nested content",
      });

      const written = await fs.readFile(path.join(tmpDir, "deep/nested/dir/file.txt"), "utf-8");
      expect(written).toBe("nested content");
    });

    it("overwrites existing file", async () => {
      await fs.writeFile(path.join(tmpDir, "existing.txt"), "old content");
      const tool = createFileWriteTool(makeCfg(tmpDir));
      await tool.execute("w3", { path: "existing.txt", content: "new content" });

      const written = await fs.readFile(path.join(tmpDir, "existing.txt"), "utf-8");
      expect(written).toBe("new content");
    });

    it("throws on path traversal", async () => {
      const tool = createFileWriteTool(makeCfg(tmpDir));
      await expect(
        tool.execute("w4", { path: "../../escape.txt", content: "bad" }),
      ).rejects.toThrow("path escapes the workspace root");
    });

    it("throws on absolute path", async () => {
      const tool = createFileWriteTool(makeCfg(tmpDir));
      await expect(
        tool.execute("w5", { path: "/tmp/escape.txt", content: "bad" }),
      ).rejects.toThrow("absolute paths are not allowed");
    });
  });

  // -------------------------------------------------------------------------
  // file_edit
  // -------------------------------------------------------------------------
  describe("file_edit", () => {
    it("replaces a unique old_string and returns context lines", async () => {
      await fs.writeFile(path.join(tmpDir, "edit.txt"), "line one\nline two\nline three\n");
      const tool = createFileEditTool(makeCfg(tmpDir));
      const result = await tool.execute("e1", {
        path: "edit.txt",
        old_string: "line two",
        new_string: "line TWO",
      });

      const text = textContent(result);
      expect(text).toContain("replaced 1 occurrence");
      expect(text).toContain("line TWO");

      const content = await fs.readFile(path.join(tmpDir, "edit.txt"), "utf-8");
      expect(content).toContain("line TWO");
      expect(content).not.toContain("line two");
    });

    it("throws when old_string is not found", async () => {
      await fs.writeFile(path.join(tmpDir, "edit2.txt"), "some content");
      const tool = createFileEditTool(makeCfg(tmpDir));
      await expect(
        tool.execute("e2", {
          path: "edit2.txt",
          old_string: "missing",
          new_string: "replacement",
        }),
      ).rejects.toThrow("old_string not found in file");
    });

    it("throws when old_string appears multiple times without replace_all", async () => {
      await fs.writeFile(path.join(tmpDir, "edit3.txt"), "foo bar foo baz foo");
      const tool = createFileEditTool(makeCfg(tmpDir));
      await expect(
        tool.execute("e3", {
          path: "edit3.txt",
          old_string: "foo",
          new_string: "qux",
        }),
      ).rejects.toThrow("appears 3 times");
    });

    it("replaces all occurrences with replace_all: true", async () => {
      await fs.writeFile(path.join(tmpDir, "edit4.txt"), "foo bar foo baz foo");
      const tool = createFileEditTool(makeCfg(tmpDir));
      const result = await tool.execute("e4", {
        path: "edit4.txt",
        old_string: "foo",
        new_string: "qux",
        replace_all: true,
      });

      const text = textContent(result);
      expect(text).toContain("replaced 3 occurrences");

      const content = await fs.readFile(path.join(tmpDir, "edit4.txt"), "utf-8");
      expect(content).toBe("qux bar qux baz qux");
    });

    it("throws when old_string equals new_string", async () => {
      await fs.writeFile(path.join(tmpDir, "edit5.txt"), "same content");
      const tool = createFileEditTool(makeCfg(tmpDir));
      await expect(
        tool.execute("e5", {
          path: "edit5.txt",
          old_string: "same",
          new_string: "same",
        }),
      ).rejects.toThrow("must be different");
    });

    it("throws when old_string is empty", async () => {
      await fs.writeFile(path.join(tmpDir, "edit6.txt"), "content");
      const tool = createFileEditTool(makeCfg(tmpDir));
      await expect(
        tool.execute("e6", {
          path: "edit6.txt",
          old_string: "",
          new_string: "replacement",
        }),
      ).rejects.toThrow("old_string is required");
    });

    it("rejects binary files", async () => {
      await fs.writeFile(path.join(tmpDir, "data.exe"), "fake binary");
      const tool = createFileEditTool(makeCfg(tmpDir));
      await expect(
        tool.execute("e7", {
          path: "data.exe",
          old_string: "fake",
          new_string: "real",
        }),
      ).rejects.toThrow("Cannot edit binary file");
    });

    it("rejects files exceeding maxEditBytes", async () => {
      const bigContent = "x".repeat(200);
      await fs.writeFile(path.join(tmpDir, "big-edit.txt"), bigContent);
      const tool = createFileEditTool(makeCfg(tmpDir, 524_288, 100));
      await expect(
        tool.execute("e8", {
          path: "big-edit.txt",
          old_string: "xxx",
          new_string: "yyy",
        }),
      ).rejects.toThrow("File exceeds maximum edit size");
    });

    it("fails gracefully when editing non-existent file", async () => {
      const tool = createFileEditTool(makeCfg(tmpDir));
      await expect(
        tool.execute("e9", {
          path: "nonexistent.txt",
          old_string: "foo",
          new_string: "bar",
        }),
      ).rejects.toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // file_glob
  // -------------------------------------------------------------------------
  describe("file_glob", () => {
    it("returns matching files", async () => {
      await fs.writeFile(path.join(tmpDir, "a.ts"), "");
      await fs.writeFile(path.join(tmpDir, "b.ts"), "");
      await fs.writeFile(path.join(tmpDir, "c.js"), "");

      const tool = createFileGlobTool(makeCfg(tmpDir));
      const result = await tool.execute("g1", { pattern: "*.ts" });

      const text = textContent(result);
      expect(text).toContain("a.ts");
      expect(text).toContain("b.ts");
      expect(text).not.toContain("c.js");
    });

    it("returns 'no files matched' when no matches", async () => {
      const tool = createFileGlobTool(makeCfg(tmpDir));
      const result = await tool.execute("g2", { pattern: "*.xyz" });

      const text = textContent(result);
      expect(text).toBe("no files matched the pattern");
    });

    it("ignores node_modules and .git", async () => {
      await fs.mkdir(path.join(tmpDir, "node_modules"), { recursive: true });
      await fs.writeFile(path.join(tmpDir, "node_modules/dep.ts"), "");
      await fs.mkdir(path.join(tmpDir, ".git"), { recursive: true });
      await fs.writeFile(path.join(tmpDir, ".git/config"), "");
      await fs.writeFile(path.join(tmpDir, "real.ts"), "");

      const tool = createFileGlobTool(makeCfg(tmpDir));
      const result = await tool.execute("g3", { pattern: "**/*" });

      const text = textContent(result);
      expect(text).toContain("real.ts");
      expect(text).not.toContain("dep.ts");
      expect(text).not.toContain("config");
    });

    it("respects path parameter for subdirectory search", async () => {
      await fs.mkdir(path.join(tmpDir, "sub"), { recursive: true });
      await fs.writeFile(path.join(tmpDir, "sub/inner.ts"), "");
      await fs.writeFile(path.join(tmpDir, "outer.ts"), "");

      const tool = createFileGlobTool(makeCfg(tmpDir));
      const result = await tool.execute("g4", { pattern: "*.ts", path: "sub" });

      const text = textContent(result);
      expect(text).toContain("inner.ts");
      expect(text).not.toContain("outer.ts");
    });

    it("shows truncation message when more than 100 results", async () => {
      // Create 105 files
      for (let i = 0; i < 105; i++) {
        await fs.writeFile(path.join(tmpDir, `file-${String(i).padStart(3, "0")}.txt`), "");
      }

      const tool = createFileGlobTool(makeCfg(tmpDir));
      const result = await tool.execute("g5", { pattern: "*.txt" });

      const text = textContent(result);
      expect(text).toContain("[5 more results not shown]");
      expect(details(result)).toMatchObject({
        totalMatches: 105,
        returned: 100,
      });
    });

    it("filters gitignored paths", async () => {
      await fs.writeFile(path.join(tmpDir, ".gitignore"), "dist/\n*.log\n");
      await fs.mkdir(path.join(tmpDir, "dist"), { recursive: true });
      await fs.writeFile(path.join(tmpDir, "dist/bundle.js"), "");
      await fs.writeFile(path.join(tmpDir, "error.log"), "");
      await fs.writeFile(path.join(tmpDir, "src.ts"), "");

      const tool = createFileGlobTool(makeCfg(tmpDir));
      const result = await tool.execute("g6", { pattern: "**/*" });

      const text = textContent(result);
      expect(text).toContain("src.ts");
      expect(text).not.toContain("bundle.js");
      expect(text).not.toContain("error.log");
    });

    it("marks binary files with [binary] suffix", async () => {
      await fs.writeFile(path.join(tmpDir, "readme.md"), "");
      await fs.writeFile(path.join(tmpDir, "image.png"), "");

      const tool = createFileGlobTool(makeCfg(tmpDir));
      const result = await tool.execute("g7", { pattern: "*" });

      const text = textContent(result);
      expect(text).toContain("image.png [binary]");
      expect(text).toContain("readme.md");
      expect(text).not.toContain("readme.md [binary]");
    });

    it("returns empty results for matching pattern in empty directory", async () => {
      await fs.mkdir(path.join(tmpDir, "empty-sub"), { recursive: true });
      const tool = createFileGlobTool(makeCfg(tmpDir));
      const result = await tool.execute("g8", { pattern: "*.ts", path: "empty-sub" });

      const text = textContent(result);
      expect(text).toBe("no files matched the pattern");
    });
  });

  // -------------------------------------------------------------------------
  // file_grep
  // -------------------------------------------------------------------------
  describe("file_grep", () => {
    it("finds matching lines in files", async () => {
      await fs.writeFile(path.join(tmpDir, "haystack.txt"), "one\ntwo\nthree\nfour\n");

      const tool = createFileGrepTool(makeCfg(tmpDir));
      const result = await tool.execute("s1", { pattern: "two" });

      const text = textContent(result);
      // Should contain the match (rg or fallback format)
      expect(text).toContain("two");
      expect(text).not.toBe("no matches found");
    });

    it("returns 'no matches found' when pattern does not match", async () => {
      await fs.writeFile(path.join(tmpDir, "empty-match.txt"), "alpha\nbeta\n");

      const tool = createFileGrepTool(makeCfg(tmpDir));
      const result = await tool.execute("s2", { pattern: "zzzzz" });

      const text = textContent(result);
      expect(text).toBe("no matches found");
    });

    it("respects max_results", async () => {
      const lines = Array.from({ length: 20 }, (_, i) => `match-${i}`).join("\n");
      await fs.writeFile(path.join(tmpDir, "many.txt"), lines);

      const tool = createFileGrepTool(makeCfg(tmpDir));
      const result = await tool.execute("s3", { pattern: "match", max_results: 3 });

      const text = textContent(result);
      // Should have at most 3 matching lines (some lines may be context)
      const matchLines = text.split("\n").filter((l) => l.includes("match-"));
      expect(matchLines.length).toBeLessThanOrEqual(3);
    });

    it("searches within a subdirectory path", async () => {
      await fs.mkdir(path.join(tmpDir, "subdir"), { recursive: true });
      await fs.writeFile(path.join(tmpDir, "subdir/target.txt"), "findme\n");
      await fs.writeFile(path.join(tmpDir, "root.txt"), "findme\n");

      const tool = createFileGrepTool(makeCfg(tmpDir));
      const result = await tool.execute("s4", { pattern: "findme", path: "subdir" });

      const text = textContent(result);
      expect(text).toContain("findme");
      // Should not contain root.txt matches
      expect(text).not.toContain("root.txt");
    });

    it("returns no matches for empty directory", async () => {
      await fs.mkdir(path.join(tmpDir, "empty-grep"), { recursive: true });
      const tool = createFileGrepTool(makeCfg(tmpDir));
      const result = await tool.execute("s5", { pattern: "anything", path: "empty-grep" });

      const text = textContent(result);
      expect(text).toBe("no matches found");
    });
  });
});
