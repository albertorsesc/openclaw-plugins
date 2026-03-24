# Changelog

## 0.1.0

Initial release.

### Changes

- Delegate complex coding tasks to the Claude Code CLI via `claude_code` tool.
- Stream-JSON NDJSON output parsing with progress reporting.
- Configurable model, max turns, timeout, output byte limit, and system prompt append.
- Workdir sandboxing: relative paths only, no traversal outside gateway cwd.
- Environment variable stripping to prevent nested Claude Code session errors.
- Throttled progress updates with tool activity summaries.
