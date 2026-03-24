import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { createClaudeCodeTool } from "./src/tool.js";

const CLAUDE_CODE_GUIDANCE = [
  "Use the `claude_code` tool for complex multi-step coding tasks: multi-file edits, refactoring, debugging, code analysis, and file operations across a codebase.",
  "Do NOT use `claude_code` for simple questions, non-coding tasks, or single-line edits you can handle directly.",
  "Provide a clear, specific task description. Include relevant file paths, constraints, and expected outcomes.",
  "Use `workdir` to scope Claude Code to a subdirectory when the task targets a specific part of the project.",
  "Use `appendSystemPrompt` to pass additional context or constraints (e.g., coding standards, forbidden patterns).",
  "Keep `maxTurns` low (1-3) for focused tasks; increase for open-ended exploration.",
].join("\n");

const plugin = {
  id: "claude-code-tool",
  name: "Claude Code Tool",
  description: "Delegate complex coding tasks to the Claude Code CLI.",
  register(api: OpenClawPluginApi) {
    api.registerTool(createClaudeCodeTool(api));
    api.on("before_prompt_build", async () => ({
      prependContext: CLAUDE_CODE_GUIDANCE,
    }));
  },
};

export default plugin;
