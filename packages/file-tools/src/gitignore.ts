import fs from "node:fs/promises";
import path from "node:path";
import ignore, { type Ignore } from "ignore";

export type { Ignore };

export async function loadGitignore(rootDir: string): Promise<Ignore> {
  const ig = ignore();
  ig.add([".git", "node_modules"]);
  const gitignorePath = path.join(rootDir, ".gitignore");
  try {
    const content = await fs.readFile(gitignorePath, "utf-8");
    ig.add(content);
  } catch {
    // No .gitignore — defaults are enough
  }
  return ig;
}

export function filterIgnored(ig: Ignore | null, relativePaths: string[]): string[] {
  if (!ig) return relativePaths;
  return ig.filter(relativePaths);
}
