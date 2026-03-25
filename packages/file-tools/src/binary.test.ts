import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasBinaryExtension, isBinaryFile } from "./binary.js";

describe("binary detection", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-binary-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe("hasBinaryExtension", () => {
    it("detects image extensions", () => {
      expect(hasBinaryExtension("photo.png")).toBe(true);
      expect(hasBinaryExtension("photo.jpg")).toBe(true);
      expect(hasBinaryExtension("photo.jpeg")).toBe(true);
      expect(hasBinaryExtension("photo.gif")).toBe(true);
      expect(hasBinaryExtension("photo.webp")).toBe(true);
    });

    it("detects executable and library extensions", () => {
      expect(hasBinaryExtension("app.exe")).toBe(true);
      expect(hasBinaryExtension("lib.dll")).toBe(true);
      expect(hasBinaryExtension("lib.so")).toBe(true);
      expect(hasBinaryExtension("lib.dylib")).toBe(true);
    });

    it("detects compiled/bytecode extensions", () => {
      expect(hasBinaryExtension("module.pyc")).toBe(true);
      expect(hasBinaryExtension("module.pyo")).toBe(true);
      expect(hasBinaryExtension("App.class")).toBe(true);
      expect(hasBinaryExtension("module.wasm")).toBe(true);
    });

    it("detects archive extensions", () => {
      expect(hasBinaryExtension("archive.zip")).toBe(true);
      expect(hasBinaryExtension("archive.gz")).toBe(true);
      expect(hasBinaryExtension("archive.tar")).toBe(true);
    });

    it("detects font extensions", () => {
      expect(hasBinaryExtension("font.ttf")).toBe(true);
      expect(hasBinaryExtension("font.woff2")).toBe(true);
    });

    it("detects database extensions", () => {
      expect(hasBinaryExtension("data.sqlite")).toBe(true);
      expect(hasBinaryExtension("data.db")).toBe(true);
      expect(hasBinaryExtension("data.sqlite3")).toBe(true);
    });

    it("detects document extensions", () => {
      expect(hasBinaryExtension("file.pdf")).toBe(true);
      expect(hasBinaryExtension("file.doc")).toBe(true);
      expect(hasBinaryExtension("file.docx")).toBe(true);
      expect(hasBinaryExtension("file.xls")).toBe(true);
      expect(hasBinaryExtension("file.pptx")).toBe(true);
    });

    it("returns false for text file extensions", () => {
      expect(hasBinaryExtension("main.ts")).toBe(false);
      expect(hasBinaryExtension("config.json")).toBe(false);
      expect(hasBinaryExtension("README.md")).toBe(false);
      expect(hasBinaryExtension("style.css")).toBe(false);
      expect(hasBinaryExtension("index.html")).toBe(false);
    });

    it("returns false for files without extension", () => {
      expect(hasBinaryExtension("Makefile")).toBe(false);
      expect(hasBinaryExtension("Dockerfile")).toBe(false);
    });

    it("is case-insensitive", () => {
      expect(hasBinaryExtension("image.PNG")).toBe(true);
      expect(hasBinaryExtension("image.Jpg")).toBe(true);
    });
  });

  describe("isBinaryFile", () => {
    it("returns true for file with binary extension", async () => {
      const filePath = path.join(tmpDir, "image.png");
      await fs.writeFile(filePath, "not actually a png but extension matters");
      expect(await isBinaryFile(filePath)).toBe(true);
    });

    it("returns true for file with null bytes", async () => {
      const filePath = path.join(tmpDir, "data.dat");
      const buf = Buffer.from([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x00, 0x57, 0x6f, 0x72, 0x6c, 0x64]);
      await fs.writeFile(filePath, buf);
      expect(await isBinaryFile(filePath)).toBe(true);
    });

    it("returns false for normal text file", async () => {
      const filePath = path.join(tmpDir, "hello.txt");
      await fs.writeFile(filePath, "Hello, world!\nThis is a text file.\n");
      expect(await isBinaryFile(filePath)).toBe(false);
    });

    it("returns false for empty file", async () => {
      const filePath = path.join(tmpDir, "empty.txt");
      await fs.writeFile(filePath, "");
      expect(await isBinaryFile(filePath)).toBe(false);
    });

    it("returns false for file with high-ASCII UTF-8 characters", async () => {
      const filePath = path.join(tmpDir, "unicode.txt");
      await fs.writeFile(filePath, "Caf\u00e9 \u00fc\u00f1\u00ee\u00e7\u00f6d\u00e9");
      expect(await isBinaryFile(filePath)).toBe(false);
    });

    it("detects binary content in known binary extension files regardless of content", async () => {
      const filePath = path.join(tmpDir, "trick.exe");
      await fs.writeFile(filePath, "This is plain text but the extension is .exe");
      expect(await isBinaryFile(filePath)).toBe(true);
    });
  });
});
