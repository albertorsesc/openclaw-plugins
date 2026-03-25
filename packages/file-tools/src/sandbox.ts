import fs from "node:fs/promises";
import path from "node:path";

function normalizeForSandbox(p: string): string {
  const normalized = path.normalize(p);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/**
 * Resolve a user-provided path within a sandboxed root directory.
 * Rejects absolute paths and paths that escape the root via traversal or symlinks.
 */
export async function resolveSandboxedPath(inputPath: string, rootDir: string): Promise<string> {
  if (!inputPath || !inputPath.trim()) {
    throw new Error("path is required");
  }

  const trimmed = inputPath.trim();

  if (path.isAbsolute(trimmed)) {
    throw new Error("absolute paths are not allowed; use a path relative to the workspace root");
  }

  const resolved = path.resolve(rootDir, trimmed);
  const normalizedRoot = normalizeForSandbox(rootDir);
  const normalizedResolved = normalizeForSandbox(resolved);

  // Check the resolved path doesn't escape root via .. traversal
  const rel = path.relative(normalizedRoot, normalizedResolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("path escapes the workspace root");
  }

  return resolved;
}

/**
 * Verify that a path's real location (after symlink resolution) stays within the root.
 * Call this after confirming the file exists on disk.
 */
export async function verifyRealPath(filePath: string, rootDir: string): Promise<void> {
  try {
    const real = await fs.realpath(filePath);
    const realRoot = await fs.realpath(rootDir);
    const normalizedReal = normalizeForSandbox(real);
    const normalizedRoot = normalizeForSandbox(realRoot);
    const rel = path.relative(normalizedRoot, normalizedReal);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error("path resolves to a location outside the workspace root (symlink escape)");
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes("outside the workspace")) {
      throw err;
    }
    // File doesn't exist yet (for write operations) — that's fine
  }
}

/**
 * Resolve and verify a path for read operations (file must exist).
 */
export async function resolveReadPath(inputPath: string, rootDir: string): Promise<string> {
  const resolved = await resolveSandboxedPath(inputPath, rootDir);
  await verifyRealPath(resolved, rootDir);
  return resolved;
}

/**
 * Resolve and verify a path for write operations (parent must be within root).
 */
export async function resolveWritePath(inputPath: string, rootDir: string): Promise<string> {
  const resolved = await resolveSandboxedPath(inputPath, rootDir);
  // For writes, verify the parent directory's realpath if it exists
  const parentDir = path.dirname(resolved);
  try {
    await fs.access(parentDir);
    await verifyRealPath(parentDir, rootDir);
  } catch (err) {
    if (err instanceof Error && err.message.includes("outside the workspace")) {
      throw err;
    }
    // Parent doesn't exist yet — will be created by mkdir -p
  }
  return resolved;
}
