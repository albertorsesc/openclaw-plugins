# @albertorsesc/openclaw-claude-code-tool

OpenClaw plugin that delegates complex coding tasks to the [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code).

The plugin registers a `claude_code` tool that your OpenClaw agent can invoke to spawn a Claude Code subprocess for multi-file edits, refactoring, debugging, code analysis, and other coding tasks that benefit from a dedicated agentic coding session.

## Requirements

- [OpenClaw](https://github.com/openclaw/openclaw) >= 2026.3.0
- [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) >= 2.1.63 installed and available in `PATH`
- Node.js >= 22

## Installation

```bash
# From npm
openclaw plugins install @albertorsesc/openclaw-claude-code-tool

# From local path
openclaw plugins install file:./path/to/openclaw-claude-code-tool
```

## Configuration

Configure via the OpenClaw CLI:

```bash
openclaw config set plugins.entries.claude-code-tool.enabled true

# Optional overrides
openclaw config set plugins.entries.claude-code-tool.config.command claude
openclaw config set plugins.entries.claude-code-tool.config.model sonnet
openclaw config set plugins.entries.claude-code-tool.config.maxTurns 5
openclaw config set plugins.entries.claude-code-tool.config.timeoutMs 300000
```

### Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `command` | string | `"claude"` | Path or name of the Claude Code CLI binary |
| `model` | string | — | Default model override (e.g., `sonnet`, `opus`) |
| `maxTurns` | number | `3` | Default max agentic turns (1-20) |
| `timeoutMs` | number | `120000` | Subprocess timeout in milliseconds (max 600000) |
| `maxOutputBytes` | number | `524288` | Maximum stdout capture in bytes (512 KB) |
| `dangerouslySkipPermissions` | boolean | `false` | Skip Claude Code permission prompts. Only enable if you understand the risks. |
| `progress` | boolean | `true` | Enable progress messages during execution |
| `progressIntervalMs` | number | `60000` | Minimum interval between progress messages (ms) |

## Tool Parameters

When the agent invokes `claude_code`, it can pass:

| Parameter | Required | Description |
|-----------|----------|-------------|
| `task` | Yes | The coding task to delegate |
| `workdir` | No | Relative subdirectory to scope the task |
| `model` | No | Model override for this invocation |
| `maxTurns` | No | Max agentic turns for this invocation (1-20) |
| `timeoutMs` | No | Timeout for this invocation (1000-600000 ms) |
| `appendSystemPrompt` | No | Additional context or constraints for Claude Code |

## How It Works

1. The agent decides a task is complex enough to delegate
2. It calls `claude_code` with a task description
3. The plugin spawns `claude -p <task> --output-format stream-json --verbose`
4. NDJSON events are parsed in real-time for progress updates
5. The final result is returned to the agent with metadata (cost, duration, tools used)

### Security

- **Path sandboxing**: `workdir` must be a relative path that stays within the gateway working directory
- **Environment isolation**: Claude Code session variables are stripped to prevent nested-session errors
- **Subprocess isolation**: No stdin, captured stdout/stderr, timeout with SIGTERM/SIGKILL escalation
- **Output limits**: Configurable max output bytes to prevent memory exhaustion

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
