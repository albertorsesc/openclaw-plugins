import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { filterIgnored, loadGitignore } from "./gitignore.js";

describe("gitignore", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-gitignore-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe("loadGitignore", () => {
    it("loads rules from .gitignore file", async () => {
      await fs.writeFile(path.join(tmpDir, ".gitignore"), "dist/\n*.log\n");
      const ig = await loadGitignore(tmpDir);
      expect(ig.ignores("dist/output.js")).toBe(true);
      expect(ig.ignores("app.log")).toBe(true);
      expect(ig.ignores("src/index.ts")).toBe(false);
    });

    it("always ignores .git and node_modules", async () => {
      const ig = await loadGitignore(tmpDir);
      expect(ig.ignores(".git")).toBe(true);
      expect(ig.ignores("node_modules")).toBe(true);
      expect(ig.ignores("node_modules/dep/index.js")).toBe(true);
    });

    it("works when no .gitignore exists", async () => {
      const ig = await loadGitignore(tmpDir);
      expect(ig.ignores("src/index.ts")).toBe(false);
      expect(ig.ignores("README.md")).toBe(false);
      // Still ignores defaults
      expect(ig.ignores(".git")).toBe(true);
      expect(ig.ignores("node_modules")).toBe(true);
    });

    it("handles negation patterns", async () => {
      await fs.writeFile(path.join(tmpDir, ".gitignore"), "*.log\n!important.log\n");
      const ig = await loadGitignore(tmpDir);
      expect(ig.ignores("debug.log")).toBe(true);
      expect(ig.ignores("important.log")).toBe(false);
    });

    it("handles nested directory patterns", async () => {
      await fs.writeFile(
        path.join(tmpDir, ".gitignore"),
        "build/\ncoverage/\n*.tmp\n",
      );
      const ig = await loadGitignore(tmpDir);
      expect(ig.ignores("build/output.js")).toBe(true);
      expect(ig.ignores("coverage/lcov.info")).toBe(true);
      expect(ig.ignores("src/temp.tmp")).toBe(true);
      expect(ig.ignores("src/index.ts")).toBe(false);
    });
  });

  describe("filterIgnored", () => {
    it("filters matching paths", async () => {
      await fs.writeFile(path.join(tmpDir, ".gitignore"), "dist/\n*.log\n");
      const ig = await loadGitignore(tmpDir);
      const paths = ["src/index.ts", "dist/bundle.js", "error.log", "README.md"];
      const filtered = filterIgnored(ig, paths);
      expect(filtered).toEqual(["src/index.ts", "README.md"]);
    });

    it("keeps non-matching paths", async () => {
      const ig = await loadGitignore(tmpDir);
      const paths = ["src/index.ts", "lib/utils.ts", "test.ts"];
      const filtered = filterIgnored(ig, paths);
      expect(filtered).toEqual(["src/index.ts", "lib/utils.ts", "test.ts"]);
    });

    it("returns all paths when ig is null", () => {
      const paths = ["a.ts", "b.ts"];
      const filtered = filterIgnored(null, paths);
      expect(filtered).toEqual(["a.ts", "b.ts"]);
    });
  });
});
