import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock execFile at module level so it's hoisted before imports
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFile: (
      cmd: string,
      args: readonly string[],
      opts: Record<string, unknown>,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      if (cmd === "rg") {
        // Simulate rg not available — force fallback path
        const err = new Error("spawn rg ENOENT") as Error & { code: string };
        err.code = "ENOENT";
        cb(err, "", "spawn rg ENOENT");
        return { exitCode: null };
      }
      // oxlint-disable-next-line typescript/no-explicit-any
      return (actual.execFile as any)(cmd, args, opts, cb);
    },
  };
});

import { createFileGrepTool } from "./tools.js";

function textContent(result: unknown, index = 0): string {
  const content = (result as { content?: Array<{ type?: string; text?: string }> } | undefined)
    ?.content;
  const entry = content?.[index];
  return entry?.type === "text" ? (entry.text ?? "") : "";
}

describe("file_grep (Node fallback)", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-grep-fallback-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("finds matches using the Node regex fallback when rg is unavailable", async () => {
    await fs.writeFile(path.join(tmpDir, "fallback.txt"), "alpha\nbeta\ngamma\n");

    const tool = createFileGrepTool({ rootDir: tmpDir, maxOutputBytes: 524_288 });
    const result = await tool.execute("fb1", { pattern: "beta" });

    const text = textContent(result);
    expect(text).toContain("beta");
    expect(text).not.toBe("no matches found");
    // Fallback format: relPath:lineNum:lineContent
    expect(text).toMatch(/fallback\.txt:\d+:beta/);
  });

  it("returns 'no matches found' via fallback when pattern does not match", async () => {
    await fs.writeFile(path.join(tmpDir, "nomatch.txt"), "alpha\nbeta\n");

    const tool = createFileGrepTool({ rootDir: tmpDir, maxOutputBytes: 524_288 });
    const result = await tool.execute("fb2", { pattern: "zzzzz" });

    const text = textContent(result);
    expect(text).toBe("no matches found");
  });

  it("respects max_results in fallback mode", async () => {
    const lines = Array.from({ length: 20 }, (_, i) => `match-${i}`).join("\n");
    await fs.writeFile(path.join(tmpDir, "many.txt"), lines);

    const tool = createFileGrepTool({ rootDir: tmpDir, maxOutputBytes: 524_288 });
    const result = await tool.execute("fb3", { pattern: "match", max_results: 3 });

    const text = textContent(result);
    const matchLines = text.split("\n").filter((l) => l.includes("match-"));
    expect(matchLines.length).toBe(3);
  });

  it("skips node_modules and .git in fallback directory search", async () => {
    await fs.mkdir(path.join(tmpDir, "node_modules"), { recursive: true });
    await fs.writeFile(path.join(tmpDir, "node_modules/dep.txt"), "target\n");
    await fs.mkdir(path.join(tmpDir, ".git"), { recursive: true });
    await fs.writeFile(path.join(tmpDir, ".git/obj"), "target\n");
    await fs.writeFile(path.join(tmpDir, "real.txt"), "target\n");

    const tool = createFileGrepTool({ rootDir: tmpDir, maxOutputBytes: 524_288 });
    const result = await tool.execute("fb4", { pattern: "target" });

    const text = textContent(result);
    expect(text).toContain("real.txt");
    expect(text).not.toContain("dep.txt");
    expect(text).not.toContain("obj");
  });

  it("skips gitignored paths in fallback", async () => {
    await fs.writeFile(path.join(tmpDir, ".gitignore"), "logs/\n");
    await fs.mkdir(path.join(tmpDir, "logs"), { recursive: true });
    await fs.writeFile(path.join(tmpDir, "logs/app.txt"), "target\n");
    await fs.writeFile(path.join(tmpDir, "src.txt"), "target\n");

    const tool = createFileGrepTool({ rootDir: tmpDir, maxOutputBytes: 524_288 });
    const result = await tool.execute("fb5", { pattern: "target" });

    const text = textContent(result);
    expect(text).toContain("src.txt");
    expect(text).not.toContain("app.txt");
  });

  it("skips binary files in fallback", async () => {
    await fs.writeFile(path.join(tmpDir, "code.ts"), "target\n");
    await fs.writeFile(path.join(tmpDir, "image.png"), "target\n");

    const tool = createFileGrepTool({ rootDir: tmpDir, maxOutputBytes: 524_288 });
    const result = await tool.execute("fb6", { pattern: "target" });

    const text = textContent(result);
    expect(text).toContain("code.ts");
    expect(text).not.toContain("image.png");
  });
});
