import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import {
  createFileEditTool,
  createFileGlobTool,
  createFileGrepTool,
  createFileReadTool,
  createFileWriteTool,
} from "./src/tools.js";

const FILE_TOOLS_GUIDANCE = [
  "You have five file operation tools: `file_read`, `file_write`, `file_edit`, `file_glob`, `file_grep`.",
  "Use them for direct file reading, writing, editing, searching, and pattern matching.",
  "`file_edit` requires the old_string to be unique in the file, or set replace_all to true.",
  "All file paths are relative to the workspace root. Absolute paths are rejected.",
].join("\n");

const plugin = {
  id: "file-tools",
  name: "File Tools",
  description: "Direct file operation tools (read, write, edit, glob, grep) for the agent.",
  register(api: OpenClawPluginApi) {
    const cfg = api.pluginConfig ?? {};
    const rootDir =
      typeof cfg.rootDir === "string" && cfg.rootDir.trim() ? cfg.rootDir.trim() : process.cwd();
    const maxOutputBytes =
      typeof cfg.maxOutputBytes === "number" && cfg.maxOutputBytes > 0
        ? cfg.maxOutputBytes
        : 524_288;
    const maxEditBytes =
      typeof cfg.maxEditBytes === "number" && cfg.maxEditBytes > 0
        ? cfg.maxEditBytes
        : 2 * 1024 * 1024;

    const toolCfg = { rootDir, maxOutputBytes, maxEditBytes };

    api.registerTool(createFileReadTool(toolCfg));
    api.registerTool(createFileWriteTool(toolCfg));
    api.registerTool(createFileEditTool(toolCfg));
    api.registerTool(createFileGlobTool(toolCfg));
    api.registerTool(createFileGrepTool(toolCfg));

    api.on("before_prompt_build", async () => ({
      prependContext: FILE_TOOLS_GUIDANCE,
    }));
  },
};

export default plugin;
