# @albertorsesc/openclaw-file-tools

OpenClaw plugin that provides five direct file operation tools for agents: read, write, edit, glob, and grep.

These tools give your agent the ability to interact with the filesystem within a sandboxed workspace directory. All paths are relative to the workspace root, with traversal and symlink escape prevention.

## Requirements

- [OpenClaw](https://github.com/openclaw/openclaw) >= 2026.3.0
- Node.js >= 22
- [ripgrep](https://github.com/BurntSushi/ripgrep) (`rg`) for the `file_grep` tool (optional; falls back to Node.js regex search if unavailable)

## Installation

```bash
# From npm
openclaw plugins install @albertorsesc/openclaw-file-tools

# From local path
openclaw plugins install file:./path/to/openclaw-file-tools
```

## Configuration

Configure via the OpenClaw CLI:

```bash
openclaw config set plugins.entries.file-tools.enabled true

# Optional overrides
openclaw config set plugins.entries.file-tools.config.rootDir /path/to/workspace
openclaw config set plugins.entries.file-tools.config.maxOutputBytes 1048576
openclaw config set plugins.entries.file-tools.config.maxEditBytes 4194304
```

### Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `rootDir` | string | `process.cwd()` | Root directory for file operations. All paths are sandboxed within this directory. |
| `maxOutputBytes` | number | `524288` | Maximum output size in bytes (512 KB). Larger outputs are truncated. |
| `maxEditBytes` | number | `2097152` | Maximum file size in bytes for `file_edit` operations (2 MB). |

## Tools

### file_read

Read a file's contents with line numbers. Supports offset and limit for large files.

| Parameter | Required | Description |
|-----------|----------|-------------|
| `path` | Yes | File path relative to the workspace root |
| `offset` | No | Line number to start reading from (1-based) |
| `limit` | No | Maximum number of lines to read |

### file_write

Write or create a file. Creates parent directories if needed. Overwrites existing files.

| Parameter | Required | Description |
|-----------|----------|-------------|
| `path` | Yes | File path relative to the workspace root |
| `content` | Yes | Content to write to the file |

### file_edit

Perform an exact string replacement in a file. By default, the old string must appear exactly once.

| Parameter | Required | Description |
|-----------|----------|-------------|
| `path` | Yes | File path relative to the workspace root |
| `old_string` | Yes | The exact string to find and replace |
| `new_string` | Yes | The replacement string |
| `replace_all` | No | Replace all occurrences instead of requiring uniqueness (default `false`) |

### file_glob

Find files matching a glob pattern. Returns matching file paths sorted by modification time (newest first).

| Parameter | Required | Description |
|-----------|----------|-------------|
| `pattern` | Yes | Glob pattern to match files (e.g., `**/*.ts`) |
| `path` | No | Directory to search in, relative to workspace root |

### file_grep

Search file contents using a regex pattern. Uses ripgrep when available, falls back to Node.js regex search.

| Parameter | Required | Description |
|-----------|----------|-------------|
| `pattern` | Yes | Regex pattern to search for in file contents |
| `path` | No | Directory or file to search in, relative to workspace root |
| `glob` | No | File filter glob (e.g., `*.ts`, `*.{js,jsx}`) |
| `context` | No | Number of context lines before and after each match |
| `max_results` | No | Maximum number of matching lines to return (default 50) |

## Security Features

- **Path sandboxing**: All file paths must be relative to the workspace root. Absolute paths are rejected.
- **Traversal prevention**: Paths containing `..` that would escape the workspace root are rejected.
- **Symlink escape detection**: Symlinks that resolve to locations outside the workspace root are blocked.
- **Binary file detection**: Binary files are detected by extension (60+ known binary extensions) and by null-byte content scanning. Binary files cannot be read or edited.
- **Gitignore awareness**: Glob results respect `.gitignore` rules. `node_modules` and `.git` directories are always excluded.
- **Output truncation**: Large outputs are truncated to the configured `maxOutputBytes` limit.
- **Edit size limits**: Files exceeding `maxEditBytes` cannot be edited to prevent memory issues.

## Development

```bash
# Install dependencies
pnpm install

# Run all checks (lint + typecheck + test)
pnpm check

# Run tests only
pnpm test

# Watch mode
pnpm test:watch
```

## License

MIT
