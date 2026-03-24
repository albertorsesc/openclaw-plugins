import { spawn } from "node:child_process";
import path from "node:path";
import { Type } from "@sinclair/typebox";
import type { AnyAgentTool, OpenClawPluginApi } from "openclaw/plugin-sdk/core";

const ClaudeCodeToolSchema = Type.Object({
  task: Type.String({ description: "The task or question to delegate to Claude Code." }),
  workdir: Type.Optional(
    Type.String({
      description:
        "Working directory for Claude Code (relative to gateway cwd). Must stay within the gateway working directory.",
    }),
  ),
  model: Type.Optional(Type.String({ description: "Model override (e.g., sonnet, opus, haiku)." })),
  maxTurns: Type.Optional(
    Type.Number({ description: "Max agentic turns (1-20).", minimum: 1, maximum: 20 }),
  ),
  timeoutMs: Type.Optional(
    Type.Number({ description: "Timeout in milliseconds.", minimum: 1000, maximum: 600000 }),
  ),
  appendSystemPrompt: Type.Optional(
    Type.String({ description: "Additional system prompt to append." }),
  ),
});

type ToolUpdateCallback = (partialResult: {
  content: Array<{ type: string; text: string }>;
  details: Record<string, unknown>;
}) => void;

function normalizeForCwdSandbox(p: string): string {
  const normalized = path.normalize(p);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function resolveCwd(cwdRaw: unknown): string {
  if (typeof cwdRaw !== "string" || !cwdRaw.trim()) {
    return process.cwd();
  }
  const cwd = cwdRaw.trim();
  if (path.isAbsolute(cwd)) {
    throw new Error("workdir must be a relative path");
  }
  const base = process.cwd();
  const resolved = path.resolve(base, cwd);

  const rel = path.relative(normalizeForCwdSandbox(base), normalizeForCwdSandbox(resolved));
  if (rel === "" || rel === ".") {
    return resolved;
  }
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("workdir must stay within the gateway working directory");
  }
  return resolved;
}

export function formatElapsed(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return `${seconds}s`;
  if (seconds === 0) return `${minutes}m`;
  return `${minutes}m ${seconds}s`;
}

export function deriveStatus(toolName: string): string {
  const lower = toolName.toLowerCase();
  if (lower.includes("read") || lower.includes("glob") || lower.includes("grep"))
    return "analyzing files";
  if (lower.includes("edit") || lower.includes("write")) return "modifying code";
  if (lower.includes("bash") || lower.includes("exec")) return "running commands";
  if (lower.includes("search")) return "searching";
  return "working";
}

type ProgressCallback = (info: { elapsed: string; tools: string[]; latestTool: string }) => void;

type StreamResult = {
  resultText: string;
  sessionId: string | undefined;
  totalCostUsd: number | undefined;
  durationApiMs: number | undefined;
  numTurns: number | undefined;
  toolsUsed: string[];
  isError: boolean;
  stopReason: string | null;
};

async function runClaudeCodeStreaming(params: {
  command: string;
  argv: string[];
  cwd: string;
  timeoutMs: number;
  maxStdoutBytes: number;
  startMs: number;
  onProgress?: ProgressCallback;
}): Promise<StreamResult> {
  const { command, argv, cwd, onProgress, startMs } = params;
  const timeoutMs = Math.max(200, params.timeoutMs);
  const maxStdoutBytes = Math.max(1024, params.maxStdoutBytes);

  const env = { ...process.env } as Record<string, string | undefined>;
  const nodeOptions = env.NODE_OPTIONS ?? "";
  if (nodeOptions.includes("--inspect")) {
    delete env.NODE_OPTIONS;
  }
  // Strip Claude Code session env vars to prevent "cannot be launched inside another session" errors
  // when the gateway process inherits these from an active Claude Code session.
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  for (const key of Object.keys(env)) {
    if (key.startsWith("CLAUDE_CODE_")) {
      delete env[key];
    }
  }

  return await new Promise<StreamResult>((resolve, reject) => {
    const child = spawn(command, argv, { cwd, stdio: ["ignore", "pipe", "pipe"], env });
    let stdoutBytes = 0;
    let stderr = "";
    let settled = false;
    let rawStdout = "";
    let buffer = "";
    let sessionId: string | undefined;
    const toolNames = new Set<string>();
    let resultText = "";
    let totalCostUsd: number | undefined;
    let durationApiMs: number | undefined;
    let numTurns: number | undefined;
    let isError = false;
    let stopReason: string | null = null;
    let gotResultEvent = false;
    let killTimer: ReturnType<typeof setTimeout>;

    const settle = (r: { ok: true; value: StreamResult } | { ok: false; error: Error }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      if (r.ok) {
        resolve(r.value);
      } else {
        reject(r.error);
      }
    };

    const failAndTerminate = (message: string) => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }, 5000);
      settle({ ok: false, error: new Error(message) });
    };

    const processEvent = (event: Record<string, unknown>) => {
      const t = event.type as string | undefined;
      if (t === "system" && event.subtype === "init") {
        sessionId = event.session_id as string | undefined;
      } else if (t === "assistant") {
        const content = (event.message as { content?: Array<Record<string, unknown>> })?.content;
        let latestTool: string | undefined;
        for (const block of content ?? []) {
          if (block.type === "tool_use" && typeof block.name === "string") {
            toolNames.add(block.name);
            latestTool = block.name;
          }
        }
        if (onProgress && latestTool && toolNames.size > 0) {
          onProgress({
            elapsed: formatElapsed(Date.now() - startMs),
            tools: [...toolNames],
            latestTool,
          });
        }
      } else if (t === "result") {
        gotResultEvent = true;
        const r = event.result;
        resultText = typeof r === "string" ? r : JSON.stringify(r, null, 2);
        if (typeof event.total_cost_usd === "number") totalCostUsd = event.total_cost_usd;
        if (typeof event.duration_api_ms === "number") durationApiMs = event.duration_api_ms;
        if (typeof event.num_turns === "number") numTurns = event.num_turns;
        isError = event.is_error === true;
        stopReason = typeof event.stop_reason === "string" ? event.stop_reason : null;
      }
    };

    const parseLine = (line: string) => {
      if (!line.trim()) return;
      try {
        processEvent(JSON.parse(line) as Record<string, unknown>);
      } catch {
        /* skip */
      }
    };

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      const str = String(chunk);
      stdoutBytes += Buffer.byteLength(str, "utf8");
      if (stdoutBytes > maxStdoutBytes) {
        failAndTerminate("claude code output exceeded maxOutputBytes");
        return;
      }
      rawStdout += str;
      buffer += str;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) parseLine(line);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const timer = setTimeout(() => failAndTerminate("claude code subprocess timed out"), timeoutMs);
    child.once("error", (err) => settle({ ok: false, error: err }));
    child.once("exit", (code) => {
      parseLine(buffer);
      if (code !== 0) {
        settle({
          ok: false,
          error: new Error(
            `claude code failed (exit ${code ?? "?"}): ${stderr.trim() || rawStdout.trim()}`,
          ),
        });
        return;
      }
      if (!gotResultEvent) resultText = rawStdout.trim();
      settle({
        ok: true,
        value: {
          resultText,
          sessionId,
          totalCostUsd,
          durationApiMs,
          numTurns,
          toolsUsed: [...toolNames],
          isError,
          stopReason,
        },
      });
    });
  });
}

export function createClaudeCodeTool(api: OpenClawPluginApi): AnyAgentTool {
  return {
    name: "claude_code",
    label: "Claude Code",
    description:
      "Delegate complex coding tasks to Claude Code CLI. Use for multi-file edits, code analysis, refactoring, debugging, and other tasks that benefit from an autonomous coding agent.",
    parameters: ClaudeCodeToolSchema,
    async execute(
      toolCallId: string,
      params: Record<string, unknown>,
      signal?: AbortSignal,
      onUpdate?: ToolUpdateCallback,
    ) {
      const cfg = (api.pluginConfig ?? {}) as Record<string, unknown>;
      const command = typeof cfg.command === "string" ? cfg.command : "claude";
      const cfgModel = typeof cfg.model === "string" ? cfg.model : undefined;
      const cfgMaxTurns = typeof cfg.maxTurns === "number" ? cfg.maxTurns : 3;
      const cfgTimeoutMs = typeof cfg.timeoutMs === "number" ? cfg.timeoutMs : 120_000;
      const cfgMaxOutputBytes =
        typeof cfg.maxOutputBytes === "number" ? cfg.maxOutputBytes : 524_288;
      const cfgDangerouslySkipPermissions = cfg.dangerouslySkipPermissions === true;
      const progressEnabled = cfg.progress !== false;
      const progressIntervalMs =
        typeof cfg.progressIntervalMs === "number" ? cfg.progressIntervalMs : 60_000;

      const task = typeof params.task === "string" ? params.task.trim() : "";
      if (!task) {
        throw new Error("task is required");
      }

      const model = typeof params.model === "string" ? params.model.trim() || cfgModel : cfgModel;
      const maxTurns =
        typeof params.maxTurns === "number"
          ? Math.min(20, Math.max(1, params.maxTurns))
          : cfgMaxTurns;
      const timeoutMs =
        typeof params.timeoutMs === "number"
          ? Math.min(600_000, Math.max(1000, params.timeoutMs))
          : cfgTimeoutMs;
      const appendSystemPrompt =
        typeof params.appendSystemPrompt === "string"
          ? params.appendSystemPrompt.trim()
          : undefined;

      const cwd = resolveCwd(params.workdir);

      const argv = [
        "-p",
        task,
        "--output-format",
        "stream-json",
        "--verbose",
        "--max-turns",
        String(maxTurns),
      ];

      if (model) {
        argv.push("--model", model);
      }
      if (appendSystemPrompt) {
        argv.push("--append-system-prompt", appendSystemPrompt);
      }
      if (cfgDangerouslySkipPermissions) {
        argv.push("--dangerously-skip-permissions");
      }

      const startMs = Date.now();

      // Build throttled progress callback when progress is enabled and onUpdate is available.
      // Initialize to startMs so the first progress fires only after the throttle interval elapses.
      let lastProgressTime = startMs;
      const onProgress: ProgressCallback | undefined =
        progressEnabled && onUpdate
          ? (info) => {
              if (signal?.aborted) return;
              const now = Date.now();
              if (now - lastProgressTime < progressIntervalMs) return;
              lastProgressTime = now;

              const recentTools = info.tools.slice(-5).join(", ");
              const status = deriveStatus(info.latestTool);
              const progressText = `\u23F3 claude_code [${info.elapsed}] \u2014 tools: ${recentTools} \u2014 ${status}`;

              onUpdate({
                content: [{ type: "text", text: progressText }],
                details: {
                  progressMessage: progressText,
                  progressKey: `claude_code:${toolCallId}`,
                },
              });
            }
          : undefined;

      const result = await runClaudeCodeStreaming({
        command,
        argv,
        cwd,
        timeoutMs,
        maxStdoutBytes: cfgMaxOutputBytes,
        startMs,
        onProgress,
      });

      const durationMs = Date.now() - startMs;

      return {
        content: [{ type: "text", text: result.resultText }],
        details: {
          exitCode: 0,
          sessionId: result.sessionId,
          model: model ?? "default",
          maxTurns,
          durationMs,
          durationApiMs: result.durationApiMs,
          totalCostUsd: result.totalCostUsd,
          numTurns: result.numTurns,
          toolsUsed: result.toolsUsed,
          stopReason: result.stopReason,
        },
      };
    },
  } as AnyAgentTool;
}
