import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { Type } from "@sinclair/typebox";
import type { AnyAgentTool } from "openclaw/plugin-sdk/core";
import { glob } from "tinyglobby";
import { hasBinaryExtension, isBinaryFile } from "./binary.js";
import { filterIgnored, loadGitignore } from "./gitignore.js";
import { resolveReadPath, resolveSandboxedPath, resolveWritePath } from "./sandbox.js";

export type ToolConfig = {
  rootDir: string;
  maxOutputBytes: number;
  maxEditBytes?: number;
};

function truncateOutput(text: string, maxBytes: number): string {
  const byteLen = Buffer.byteLength(text, "utf-8");
  if (byteLen <= maxBytes) return text;
  const buf = Buffer.from(text, "utf-8");
  const truncated = buf.subarray(0, maxBytes - 24).toString("utf-8");
  return `${truncated}\n\n[output truncated]`;
}

// ---------------------------------------------------------------------------
// file_read
// ---------------------------------------------------------------------------

const FileReadSchema = Type.Object({
  path: Type.String({ description: "File path relative to the workspace root." }),
  offset: Type.Optional(
    Type.Number({ description: "Line number to start reading from (1-based).", minimum: 1 }),
  ),
  limit: Type.Optional(
    Type.Number({ description: "Maximum number of lines to read.", minimum: 1 }),
  ),
});

export function createFileReadTool(cfg: ToolConfig): AnyAgentTool {
  return {
    name: "file_read",
    label: "File Read",
    description:
      "Read a file's contents. Returns the file content with line numbers. Use offset/limit for large files.",
    parameters: FileReadSchema,
    async execute(_toolCallId: string, params: Record<string, unknown>) {
      const filePath = await resolveReadPath(String(params.path ?? ""), cfg.rootDir);
      if (await isBinaryFile(filePath)) {
        throw new Error(
          `Cannot read binary file: ${params.path}. Use file_glob to find text files.`,
        );
      }
      const raw = await fs.readFile(filePath, "utf-8");

      let lines = raw.split("\n");
      const totalLines = lines.length;

      const offset = typeof params.offset === "number" ? Math.max(1, Math.trunc(params.offset)) : 1;
      const limit =
        typeof params.limit === "number" ? Math.max(1, Math.trunc(params.limit)) : undefined;

      if (offset > 1) {
        lines = lines.slice(offset - 1);
      }
      if (limit !== undefined) {
        lines = lines.slice(0, limit);
      }

      // Number lines starting from the offset
      const startLine = offset;
      const numbered = lines.map((line, i) => `${String(startLine + i).padStart(6, " ")}\t${line}`);
      let text = numbered.join("\n");
      text = truncateOutput(text, cfg.maxOutputBytes);

      return {
        content: [{ type: "text", text }],
        details: { path: filePath, totalLines, linesReturned: lines.length, startLine },
      };
    },
  } as AnyAgentTool;
}

// ---------------------------------------------------------------------------
// file_write
// ---------------------------------------------------------------------------

const FileWriteSchema = Type.Object({
  path: Type.String({ description: "File path relative to the workspace root." }),
  content: Type.String({ description: "Content to write to the file." }),
});

export function createFileWriteTool(cfg: ToolConfig): AnyAgentTool {
  return {
    name: "file_write",
    label: "File Write",
    description:
      "Write or create a file. Creates parent directories if needed. Overwrites existing files.",
    parameters: FileWriteSchema,
    async execute(_toolCallId: string, params: Record<string, unknown>) {
      const content = String(params.content ?? "");
      const filePath = await resolveWritePath(String(params.path ?? ""), cfg.rootDir);

      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, content, "utf-8");

      const byteLen = Buffer.byteLength(content, "utf-8");
      const lineCount = content.split("\n").length;

      return {
        content: [
          { type: "text", text: `wrote ${byteLen} bytes (${lineCount} lines) to ${params.path}` },
        ],
        details: { path: filePath, bytes: byteLen, lines: lineCount },
      };
    },
  } as AnyAgentTool;
}

// ---------------------------------------------------------------------------
// file_edit
// ---------------------------------------------------------------------------

const FileEditSchema = Type.Object({
  path: Type.String({ description: "File path relative to the workspace root." }),
  old_string: Type.String({ description: "The exact string to find and replace." }),
  new_string: Type.String({ description: "The replacement string." }),
  replace_all: Type.Optional(
    Type.Boolean({
      description: "Replace all occurrences instead of requiring uniqueness (default false).",
    }),
  ),
});

export function createFileEditTool(cfg: ToolConfig): AnyAgentTool {
  return {
    name: "file_edit",
    label: "File Edit",
    description:
      "Perform an exact string replacement in a file. By default, old_string must appear exactly once. Use replace_all for multiple occurrences.",
    parameters: FileEditSchema,
    async execute(_toolCallId: string, params: Record<string, unknown>) {
      const filePath = await resolveReadPath(String(params.path ?? ""), cfg.rootDir);
      if (await isBinaryFile(filePath)) {
        throw new Error(`Cannot edit binary file: ${params.path}`);
      }
      const maxBytes = cfg.maxEditBytes ?? 2 * 1024 * 1024;
      const stat = await fs.stat(filePath);
      if (stat.size > maxBytes) {
        throw new Error(
          `File exceeds maximum edit size (${stat.size} bytes > ${maxBytes} bytes): ${params.path}`,
        );
      }
      const oldString = String(params.old_string ?? "");
      const newString = String(params.new_string ?? "");
      const replaceAll = params.replace_all === true;

      if (!oldString) {
        throw new Error("old_string is required and must not be empty");
      }
      if (oldString === newString) {
        throw new Error("old_string and new_string must be different");
      }

      const content = await fs.readFile(filePath, "utf-8");

      if (!content.includes(oldString)) {
        throw new Error(
          "old_string not found in file. Ensure the string matches exactly, including whitespace and indentation.",
        );
      }

      if (!replaceAll) {
        const firstIdx = content.indexOf(oldString);
        const secondIdx = content.indexOf(oldString, firstIdx + 1);
        if (secondIdx !== -1) {
          const occurrences = content.split(oldString).length - 1;
          throw new Error(
            `old_string appears ${occurrences} times in the file. Use replace_all: true to replace all occurrences, or provide a more specific old_string.`,
          );
        }
      }

      const updated = replaceAll
        ? content.split(oldString).join(newString)
        : content.replace(oldString, newString);

      await fs.writeFile(filePath, updated, "utf-8");

      // Show context around the replacement
      const replacementIdx = updated.indexOf(newString);
      const lines = updated.split("\n");
      let currentPos = 0;
      let replacementLine = 0;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (currentPos + line.length >= replacementIdx) {
          replacementLine = i;
          break;
        }
        currentPos += line.length + 1; // +1 for newline
      }

      const contextStart = Math.max(0, replacementLine - 3);
      const contextEnd = Math.min(lines.length, replacementLine + newString.split("\n").length + 3);
      const contextLines = lines.slice(contextStart, contextEnd);
      const numbered = contextLines.map(
        (line, i) => `${String(contextStart + i + 1).padStart(6, " ")}\t${line}`,
      );

      const replacements = replaceAll ? content.split(oldString).length - 1 : 1;

      return {
        content: [
          {
            type: "text",
            text: `replaced ${replacements} occurrence${replacements > 1 ? "s" : ""} in ${params.path}\n\n${numbered.join("\n")}`,
          },
        ],
        details: { path: filePath, replacements },
      };
    },
  } as AnyAgentTool;
}

// ---------------------------------------------------------------------------
// file_glob
// ---------------------------------------------------------------------------

const FileGlobSchema = Type.Object({
  pattern: Type.String({
    description: 'Glob pattern to match files (e.g., "**/*.ts", "src/**/*.json").',
  }),
  path: Type.Optional(
    Type.String({ description: "Directory to search in, relative to workspace root." }),
  ),
});

export function createFileGlobTool(cfg: ToolConfig): AnyAgentTool {
  return {
    name: "file_glob",
    label: "File Glob",
    description:
      "Find files matching a glob pattern. Returns matching file paths sorted by modification time.",
    parameters: FileGlobSchema,
    async execute(_toolCallId: string, params: Record<string, unknown>) {
      const pattern = String(params.pattern ?? "");
      if (!pattern) throw new Error("pattern is required");

      let searchDir = cfg.rootDir;
      if (typeof params.path === "string" && params.path.trim()) {
        searchDir = await resolveSandboxedPath(params.path.trim(), cfg.rootDir);
      }

      const rawMatches = await glob([pattern], {
        cwd: searchDir,
        dot: false,
        ignore: ["**/node_modules/**", "**/.git/**"],
        expandDirectories: false,
        onlyFiles: true,
      });

      const ig = await loadGitignore(searchDir);
      const matches = filterIgnored(ig, rawMatches);

      // Sort by modification time (newest first)
      const withStats = await Promise.all(
        matches.map(async (file) => {
          const absPath = path.resolve(searchDir, file);
          try {
            const stat = await fs.stat(absPath);
            return { file, mtime: stat.mtimeMs };
          } catch {
            return { file, mtime: 0 };
          }
        }),
      );
      withStats.sort((a, b) => b.mtime - a.mtime);

      const maxResults = 100;
      const limited = withStats.slice(0, maxResults);
      const lines = limited.map((entry) =>
        hasBinaryExtension(entry.file) ? `${entry.file} [binary]` : entry.file,
      );

      let text = lines.join("\n");
      if (withStats.length > maxResults) {
        text += `\n\n[${withStats.length - maxResults} more results not shown]`;
      }
      if (!text) {
        text = "no files matched the pattern";
      }

      return {
        content: [{ type: "text", text }],
        details: { totalMatches: withStats.length, returned: limited.length, pattern, searchDir },
      };
    },
  } as AnyAgentTool;
}

// ---------------------------------------------------------------------------
// file_grep
// ---------------------------------------------------------------------------

const FileGrepSchema = Type.Object({
  pattern: Type.String({ description: "Regex pattern to search for in file contents." }),
  path: Type.Optional(
    Type.String({ description: "Directory or file to search in, relative to workspace root." }),
  ),
  glob: Type.Optional(
    Type.String({ description: 'File filter glob (e.g., "*.ts", "*.{js,jsx}").' }),
  ),
  context: Type.Optional(
    Type.Number({
      description: "Number of context lines before and after each match.",
      minimum: 0,
    }),
  ),
  max_results: Type.Optional(
    Type.Number({
      description: "Maximum number of matching lines to return (default 50).",
      minimum: 1,
    }),
  ),
});

async function grepWithRg(params: {
  pattern: string;
  searchPath: string;
  fileGlob: string | undefined;
  context: number;
  maxResults: number;
}): Promise<string> {
  const { pattern, searchPath, fileGlob, context, maxResults } = params;
  const args = ["--color=never", "--line-number", "--no-heading", `--max-count=${maxResults}`];
  if (context > 0) {
    args.push(`-C`, String(context));
  }
  if (fileGlob) {
    args.push("--glob", fileGlob);
  }
  args.push("--", pattern, searchPath);

  return await new Promise<string>((resolve, reject) => {
    const child = execFile(
      "rg",
      args,
      { maxBuffer: 2 * 1024 * 1024, timeout: 30_000 },
      (err, stdout, stderr) => {
        if (err) {
          // rg exits with code 1 when no matches found
          if (child.exitCode === 1) {
            resolve("no matches found");
            return;
          }
          reject(new Error(stderr || err.message));
          return;
        }
        resolve(stdout.trim() || "no matches found");
      },
    );
  });
}

async function grepFallback(params: {
  pattern: string;
  searchPath: string;
  maxResults: number;
}): Promise<string> {
  const { pattern, searchPath, maxResults } = params;
  const regex = new RegExp(pattern, "g");
  const results: string[] = [];

  const stat = await fs.stat(searchPath);
  const isDir = stat.isDirectory();
  const ig = isDir ? await loadGitignore(searchPath) : null;

  async function searchFile(filePath: string, relPath: string) {
    if (hasBinaryExtension(relPath)) return;
    try {
      const content = await fs.readFile(filePath, "utf-8");
      const lines = content.split("\n");
      for (let i = 0; i < lines.length && results.length < maxResults; i++) {
        const line = lines[i] ?? "";
        if (regex.test(line)) {
          results.push(`${relPath}:${i + 1}:${line}`);
        }
        regex.lastIndex = 0;
      }
    } catch {
      // Skip unreadable files
    }
  }

  async function searchDir(dirPath: string, relBase: string) {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (results.length >= maxResults) break;
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const fullPath = path.join(dirPath, entry.name);
      const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (ig && ig.ignores(`${relPath}/`)) continue;
        await searchDir(fullPath, relPath);
      } else if (entry.isFile()) {
        if (ig && ig.ignores(relPath)) continue;
        await searchFile(fullPath, relPath);
      }
    }
  }

  if (stat.isFile()) {
    await searchFile(searchPath, path.basename(searchPath));
  } else {
    await searchDir(searchPath, "");
  }

  return results.join("\n") || "no matches found";
}

export function createFileGrepTool(cfg: ToolConfig): AnyAgentTool {
  return {
    name: "file_grep",
    label: "File Grep",
    description:
      "Search file contents using a regex pattern. Uses ripgrep when available, falls back to Node regex search.",
    parameters: FileGrepSchema,
    async execute(_toolCallId: string, params: Record<string, unknown>) {
      const pattern = String(params.pattern ?? "");
      if (!pattern) throw new Error("pattern is required");

      let searchPath = cfg.rootDir;
      if (typeof params.path === "string" && params.path.trim()) {
        searchPath = await resolveSandboxedPath(params.path.trim(), cfg.rootDir);
      }

      const fileGlob =
        typeof params.glob === "string" ? params.glob.trim() || undefined : undefined;
      const context =
        typeof params.context === "number" ? Math.max(0, Math.trunc(params.context)) : 0;
      const maxResults =
        typeof params.max_results === "number" ? Math.max(1, Math.trunc(params.max_results)) : 50;

      let text: string;
      try {
        text = await grepWithRg({ pattern, searchPath, fileGlob, context, maxResults });
      } catch {
        // rg not available or failed — use fallback
        text = await grepFallback({ pattern, searchPath, maxResults });
      }

      text = truncateOutput(text, cfg.maxOutputBytes);

      return {
        content: [{ type: "text", text }],
        details: { pattern, searchPath },
      };
    },
  } as AnyAgentTool;
}
