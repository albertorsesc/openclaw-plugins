# Changelog

## 0.1.0

Initial release.

### Changes

- Five agent tools: `file_read`, `file_write`, `file_edit`, `file_glob`, `file_grep`.
- Path sandboxing with traversal prevention and symlink escape detection.
- Binary file detection by extension and null-byte scanning.
- Gitignore-aware glob filtering via the `ignore` package.
- Ripgrep integration with automatic Node.js regex fallback when `rg` is unavailable.
- Configurable output size limits and edit size limits.
- Agent guidance injection via `before_prompt_build` hook.
