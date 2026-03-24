import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawnState = vi.hoisted(() => ({
  queue: [] as Array<{ stdout: string; stderr?: string; exitCode?: number; error?: Error }>,
  spawn: vi.fn(),
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (...args: unknown[]) => spawnState.spawn(...args),
  };
});

// Import after mock setup
const { createClaudeCodeTool, formatElapsed, deriveStatus } = await import("./tool.js");

/** Build NDJSON stdout from stream-json events. */
function ndjson(...events: Array<Record<string, unknown>>): string {
  return events.map((e) => JSON.stringify(e)).join("\n") + "\n";
}

/** Minimal init event. */
function initEvent(sessionId = "ses_abc123") {
  return { type: "system", subtype: "init", session_id: sessionId, tools: [] };
}

/** Minimal result event. */
function resultEvent(result: string, extras: Record<string, unknown> = {}) {
  return {
    type: "result",
    subtype: "success",
    result,
    total_cost_usd: 0.003,
    duration_api_ms: 890,
    num_turns: 1,
    is_error: false,
    stop_reason: "end_turn",
    ...extras,
  };
}

/** Assistant event with optional tool_use blocks. */
function assistantEvent(toolNames: string[] = []) {
  const content: Array<Record<string, unknown>> = [
    { type: "text", text: "thinking..." },
    ...toolNames.map((name) => ({ type: "tool_use", id: "tu_1", name, input: {} })),
  ];
  return { type: "assistant", message: { content } };
}

function fakeApi(overrides: Partial<OpenClawPluginApi> = {}): OpenClawPluginApi {
  return {
    id: "claude-code-tool",
    name: "Claude Code Tool",
    source: "test",
    config: {},
    pluginConfig: {},
    // oxlint-disable-next-line typescript/no-explicit-any
    runtime: { version: "test" } as any,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    registerTool() {},
    registerChannel() {},
    registerGatewayMethod() {},
    registerCli() {},
    registerService() {},
    registerProvider() {},
    registerHook() {},
    registerHttpRoute() {},
    registerCommand() {},
    on() {},
    resolvePath: (p: string) => p,
    ...overrides,
  } as unknown as OpenClawPluginApi;
}

function setupMockSpawn() {
  spawnState.spawn.mockReset();
  spawnState.queue.length = 0;
  spawnState.spawn.mockImplementation(() => {
    const next = spawnState.queue.shift() ?? { stdout: "" };
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      kill: (signal?: string) => boolean;
    };
    child.stdout = stdout;
    child.stderr = stderr;
    child.kill = () => true;

    if (next.error) {
      setImmediate(() => child.emit("error", next.error));
    } else {
      setImmediate(() => {
        if (next.stderr) stderr.end(next.stderr);
        else stderr.end();
        stdout.end(next.stdout);
        child.emit("exit", next.exitCode ?? 0);
      });
    }

    return child;
  });
}

describe("claude-code-tool", () => {
  let cwdSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    setupMockSpawn();
    cwdSpy = vi.spyOn(process, "cwd").mockReturnValue("/fake/gateway");
  });

  afterEach(() => {
    cwdSpy.mockRestore();
  });

  describe("resolveCwd (via execute workdir param)", () => {
    it("uses process.cwd when workdir is empty", async () => {
      spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });
      const tool = createClaudeCodeTool(fakeApi());
      await tool.execute("c1", { task: "do something", workdir: "" });

      const [, , options] = spawnState.spawn.mock.calls[0] ?? [];
      expect(options.cwd).toBe("/fake/gateway");
    });

    it("uses process.cwd when workdir is undefined", async () => {
      spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });
      const tool = createClaudeCodeTool(fakeApi());
      await tool.execute("c2", { task: "do something" });

      const [, , options] = spawnState.spawn.mock.calls[0] ?? [];
      expect(options.cwd).toBe("/fake/gateway");
    });

    it("resolves relative workdir within gateway cwd", async () => {
      spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });
      const tool = createClaudeCodeTool(fakeApi());
      await tool.execute("c3", { task: "do something", workdir: "subdir" });

      const [, , options] = spawnState.spawn.mock.calls[0] ?? [];
      expect(options.cwd).toBe("/fake/gateway/subdir");
    });

    it("throws on absolute workdir path", async () => {
      const tool = createClaudeCodeTool(fakeApi());
      await expect(
        tool.execute("c4", { task: "do something", workdir: "/etc/passwd" }),
      ).rejects.toThrow("workdir must be a relative path");
    });

    it("throws on path traversal outside gateway directory", async () => {
      const tool = createClaudeCodeTool(fakeApi());
      await expect(
        tool.execute("c5", { task: "do something", workdir: "../../etc" }),
      ).rejects.toThrow("workdir must stay within the gateway working directory");
    });
  });

  describe("stream-json parsing", () => {
    it("extracts result text from result event", async () => {
      spawnState.queue.push({
        stdout: ndjson(initEvent(), resultEvent("extracted text")),
      });
      const tool = createClaudeCodeTool(fakeApi());
      const res = await tool.execute("s1", { task: "do something" });

      expect(res.content).toMatchObject([{ type: "text", text: "extracted text" }]);
    });

    it("captures session_id from init event", async () => {
      spawnState.queue.push({
        stdout: ndjson(initEvent("ses_xyz"), resultEvent("ok")),
      });
      const tool = createClaudeCodeTool(fakeApi());
      const res = await tool.execute("s2", { task: "do something" });

      expect((res.details as Record<string, unknown>).sessionId).toBe("ses_xyz");
    });

    it("captures cost and duration from result event", async () => {
      spawnState.queue.push({
        stdout: ndjson(
          initEvent(),
          resultEvent("ok", { total_cost_usd: 0.05, duration_api_ms: 1234, num_turns: 5 }),
        ),
      });
      const tool = createClaudeCodeTool(fakeApi());
      const res = await tool.execute("s3", { task: "do something" });
      const details = res.details as Record<string, unknown>;

      expect(details.totalCostUsd).toBe(0.05);
      expect(details.durationApiMs).toBe(1234);
      expect(details.numTurns).toBe(5);
    });

    it("captures tool names from assistant events", async () => {
      spawnState.queue.push({
        stdout: ndjson(
          initEvent(),
          assistantEvent(["Read", "Write"]),
          assistantEvent(["Read", "Bash"]),
          resultEvent("done"),
        ),
      });
      const tool = createClaudeCodeTool(fakeApi());
      const res = await tool.execute("s4", { task: "do something" });
      const details = res.details as Record<string, unknown>;

      const toolsUsed = details.toolsUsed as string[];
      expect(toolsUsed).toContain("Read");
      expect(toolsUsed).toContain("Write");
      expect(toolsUsed).toContain("Bash");
      expect(toolsUsed).toHaveLength(3);
    });

    it("captures stop_reason from result event", async () => {
      spawnState.queue.push({
        stdout: ndjson(initEvent(), resultEvent("ok", { stop_reason: "max_turns" })),
      });
      const tool = createClaudeCodeTool(fakeApi());
      const res = await tool.execute("s5", { task: "do something" });

      expect((res.details as Record<string, unknown>).stopReason).toBe("max_turns");
    });

    it("falls back to raw stdout when no result event is found", async () => {
      spawnState.queue.push({ stdout: "plain text output\n" });
      const tool = createClaudeCodeTool(fakeApi());
      const res = await tool.execute("s6", { task: "do something" });

      expect(res.content).toMatchObject([{ type: "text", text: "plain text output" }]);
    });

    it("handles non-string result by JSON-stringifying", async () => {
      spawnState.queue.push({
        stdout: ndjson(initEvent(), resultEvent({ nested: true } as unknown as string)),
      });
      const tool = createClaudeCodeTool(fakeApi());
      const res = await tool.execute("s7", { task: "do something" });

      const text = (res.content as Array<{ text: string }>)[0]!.text;
      expect(JSON.parse(text)).toEqual({ nested: true });
    });
  });

  describe("tool creation", () => {
    it("returns proper tool shape", () => {
      const tool = createClaudeCodeTool(fakeApi());
      expect(tool.name).toBe("claude_code");
      expect(tool.label).toBe("Claude Code");
      expect(tool.description).toBeDefined();
      expect(tool.description).toContain("coding tasks");
      expect(tool.parameters).toBeDefined();
      expect(typeof tool.execute).toBe("function");
    });

    it("schema includes expected properties", () => {
      const tool = createClaudeCodeTool(fakeApi());
      const schema = tool.parameters as { properties?: Record<string, unknown> };
      expect(schema.properties).toHaveProperty("task");
      expect(schema.properties).toHaveProperty("workdir");
      expect(schema.properties).toHaveProperty("model");
      expect(schema.properties).toHaveProperty("maxTurns");
      expect(schema.properties).toHaveProperty("timeoutMs");
      expect(schema.properties).toHaveProperty("appendSystemPrompt");
    });
  });

  describe("execute happy path", () => {
    it("spawns subprocess and returns result with details", async () => {
      spawnState.queue.push({
        stdout: ndjson(
          initEvent("ses_main"),
          resultEvent("success", {
            total_cost_usd: 0.01,
            duration_api_ms: 500,
            num_turns: 2,
            stop_reason: "end_turn",
          }),
        ),
      });
      const tool = createClaudeCodeTool(fakeApi());
      const res = await tool.execute("h1", { task: "fix the bug" });

      expect(spawnState.spawn).toHaveBeenCalledTimes(1);
      expect(res.content).toMatchObject([{ type: "text", text: "success" }]);
      const details = res.details as Record<string, unknown>;
      expect(details).toMatchObject({
        exitCode: 0,
        model: "default",
        maxTurns: 3,
        sessionId: "ses_main",
        totalCostUsd: 0.01,
        durationApiMs: 500,
        numTurns: 2,
        stopReason: "end_turn",
      });
      expect(typeof details.durationMs).toBe("number");
      expect(details.toolsUsed).toEqual([]);
    });
  });

  describe("execute error cases", () => {
    it("throws on non-zero exit code", async () => {
      spawnState.queue.push({ stdout: "", stderr: "something broke", exitCode: 1 });
      const tool = createClaudeCodeTool(fakeApi());

      await expect(tool.execute("err1", { task: "do something" })).rejects.toThrow(
        /claude code failed.*exit 1/,
      );
    });

    it("throws on spawn error", async () => {
      spawnState.queue.push({ stdout: "", error: new Error("ENOENT: command not found") });
      const tool = createClaudeCodeTool(fakeApi());

      await expect(tool.execute("err2", { task: "do something" })).rejects.toThrow(
        "ENOENT: command not found",
      );
    });

    it("throws when task is empty", async () => {
      const tool = createClaudeCodeTool(fakeApi());
      await expect(tool.execute("err3", { task: "" })).rejects.toThrow("task is required");
    });

    it("throws when task is whitespace-only", async () => {
      const tool = createClaudeCodeTool(fakeApi());
      await expect(tool.execute("err4", { task: "   " })).rejects.toThrow("task is required");
    });
  });

  describe("config overrides", () => {
    it("uses pluginConfig model when param model is not provided", async () => {
      spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });
      const tool = createClaudeCodeTool(
        fakeApi({
          pluginConfig: { model: "opus" },
        } as Partial<OpenClawPluginApi>),
      );
      await tool.execute("cfg1", { task: "do something" });

      const [, argv] = spawnState.spawn.mock.calls[0] ?? [];
      expect(argv).toContain("--model");
      expect(argv).toContain("opus");
    });

    it("uses pluginConfig maxTurns as default", async () => {
      spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });
      const tool = createClaudeCodeTool(
        fakeApi({
          pluginConfig: { maxTurns: 10 },
        } as Partial<OpenClawPluginApi>),
      );
      await tool.execute("cfg2", { task: "do something" });

      const [, argv] = spawnState.spawn.mock.calls[0] ?? [];
      const maxTurnsIdx = (argv as string[]).indexOf("--max-turns");
      expect((argv as string[])[maxTurnsIdx + 1]).toBe("10");
    });

    it("uses pluginConfig command", async () => {
      spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });
      const tool = createClaudeCodeTool(
        fakeApi({
          pluginConfig: { command: "/usr/local/bin/claude" },
        } as Partial<OpenClawPluginApi>),
      );
      await tool.execute("cfg3", { task: "do something" });

      const [command] = spawnState.spawn.mock.calls[0] ?? [];
      expect(command).toBe("/usr/local/bin/claude");
    });

    it("adds --dangerously-skip-permissions when configured", async () => {
      spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });
      const tool = createClaudeCodeTool(
        fakeApi({
          pluginConfig: { dangerouslySkipPermissions: true },
        } as Partial<OpenClawPluginApi>),
      );
      await tool.execute("cfg4", { task: "do something" });

      const [, argv] = spawnState.spawn.mock.calls[0] ?? [];
      expect(argv).toContain("--dangerously-skip-permissions");
    });

    it("does not add --dangerously-skip-permissions when not configured", async () => {
      spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });
      const tool = createClaudeCodeTool(fakeApi());
      await tool.execute("cfg5", { task: "do something" });

      const [, argv] = spawnState.spawn.mock.calls[0] ?? [];
      expect(argv).not.toContain("--dangerously-skip-permissions");
    });

    it("param model overrides pluginConfig model", async () => {
      spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });
      const tool = createClaudeCodeTool(
        fakeApi({
          pluginConfig: { model: "sonnet" },
        } as Partial<OpenClawPluginApi>),
      );
      await tool.execute("cfg6", { task: "do something", model: "haiku" });

      const [, argv] = spawnState.spawn.mock.calls[0] ?? [];
      const modelIdx = (argv as string[]).indexOf("--model");
      expect((argv as string[])[modelIdx + 1]).toBe("haiku");
    });
  });

  describe("subprocess argv", () => {
    it("includes required flags with stream-json format", async () => {
      spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });
      const tool = createClaudeCodeTool(fakeApi());
      await tool.execute("argv1", { task: "fix bug" });

      const [command, argv] = spawnState.spawn.mock.calls[0] ?? [];
      expect(command).toBe("claude");
      expect(argv).toContain("-p");
      expect(argv).toContain("fix bug");
      expect(argv).toContain("--output-format");
      expect(argv).toContain("stream-json");
      expect(argv).toContain("--max-turns");
      expect(argv).toContain("3");
    });

    it("includes --model when model is specified", async () => {
      spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });
      const tool = createClaudeCodeTool(fakeApi());
      await tool.execute("argv2", { task: "analyze code", model: "opus" });

      const [, argv] = spawnState.spawn.mock.calls[0] ?? [];
      expect(argv).toContain("--model");
      expect(argv).toContain("opus");
    });

    it("omits --model when no model is specified", async () => {
      spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });
      const tool = createClaudeCodeTool(fakeApi());
      await tool.execute("argv3", { task: "analyze code" });

      const [, argv] = spawnState.spawn.mock.calls[0] ?? [];
      expect(argv).not.toContain("--model");
    });

    it("includes --append-system-prompt when provided", async () => {
      spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });
      const tool = createClaudeCodeTool(fakeApi());
      await tool.execute("argv4", {
        task: "refactor",
        appendSystemPrompt: "Follow style guide",
      });

      const [, argv] = spawnState.spawn.mock.calls[0] ?? [];
      expect(argv).toContain("--append-system-prompt");
      expect(argv).toContain("Follow style guide");
    });

    it("clamps maxTurns between 1 and 20", async () => {
      spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });
      const tool = createClaudeCodeTool(fakeApi());
      await tool.execute("argv5", { task: "do something", maxTurns: 50 });

      const [, argv] = spawnState.spawn.mock.calls[0] ?? [];
      const maxTurnsIdx = (argv as string[]).indexOf("--max-turns");
      expect((argv as string[])[maxTurnsIdx + 1]).toBe("20");
    });
  });

  describe("progress", () => {
    it("does not call onUpdate for instant completions (no throttle window elapsed)", async () => {
      spawnState.queue.push({
        stdout: ndjson(initEvent(), assistantEvent(["Read", "Grep"]), resultEvent("done")),
      });
      const tool = createClaudeCodeTool(fakeApi());
      const onUpdate = vi.fn();
      await tool.execute("p1", { task: "do something" }, undefined, onUpdate);

      // Spawn delivers all events in a single setImmediate, so elapsed is ~0ms.
      // With a 60s default throttle, no progress should fire.
      expect(onUpdate).not.toHaveBeenCalled();
    });

    it("calls onUpdate when throttle interval has elapsed", async () => {
      // Use a very short throttle interval to trigger progress in tests.
      spawnState.queue.push({
        stdout: ndjson(
          initEvent(),
          assistantEvent(["Read"]),
          assistantEvent(["Edit"]),
          resultEvent("done"),
        ),
      });
      const tool = createClaudeCodeTool(
        fakeApi({
          pluginConfig: { progressIntervalMs: 0 },
        } as Partial<OpenClawPluginApi>),
      );
      const onUpdate = vi.fn();
      await tool.execute("p2", { task: "do something" }, undefined, onUpdate);

      // With progressIntervalMs=0, every assistant event with tool_use triggers progress.
      expect(onUpdate).toHaveBeenCalled();
      const call = onUpdate.mock.calls[0]![0];
      expect(call.content).toHaveLength(1);
      expect(call.content[0].type).toBe("text");
      expect(call.content[0].text).toContain("claude_code");
      expect(call.content[0].text).toContain("Read");
      expect(call.details.progressMessage).toBe(call.content[0].text);
    });

    it("suppresses progress when config.progress is false", async () => {
      spawnState.queue.push({
        stdout: ndjson(initEvent(), assistantEvent(["Read"]), resultEvent("done")),
      });
      const tool = createClaudeCodeTool(
        fakeApi({
          pluginConfig: { progress: false, progressIntervalMs: 0 },
        } as Partial<OpenClawPluginApi>),
      );
      const onUpdate = vi.fn();
      await tool.execute("p3", { task: "do something" }, undefined, onUpdate);

      expect(onUpdate).not.toHaveBeenCalled();
    });

    it("suppresses progress when onUpdate is not provided", async () => {
      spawnState.queue.push({
        stdout: ndjson(initEvent(), assistantEvent(["Read"]), resultEvent("done")),
      });
      const tool = createClaudeCodeTool(
        fakeApi({
          pluginConfig: { progressIntervalMs: 0 },
        } as Partial<OpenClawPluginApi>),
      );
      // No onUpdate passed — should not throw.
      const res = await tool.execute("p4", { task: "do something" });
      expect(res.content).toMatchObject([{ type: "text", text: "done" }]);
    });

    it("respects throttle interval and skips rapid events", async () => {
      // progressIntervalMs=0 means every event fires, but let's test with a larger value.
      // Since all events arrive in ~0ms via setImmediate, only the first should fire
      // when progressIntervalMs is set to a value like 10000.
      spawnState.queue.push({
        stdout: ndjson(
          initEvent(),
          assistantEvent(["Read"]),
          assistantEvent(["Edit"]),
          assistantEvent(["Bash"]),
          resultEvent("done"),
        ),
      });
      const tool = createClaudeCodeTool(
        fakeApi({
          pluginConfig: { progressIntervalMs: 10000 },
        } as Partial<OpenClawPluginApi>),
      );
      const onUpdate = vi.fn();
      await tool.execute("p5", { task: "do something" }, undefined, onUpdate);

      // All 3 events arrive within ~0ms; only the first should pass the 10s throttle.
      expect(onUpdate.mock.calls.length).toBeLessThanOrEqual(1);
    });

    it("includes cumulative tools in progress message", async () => {
      spawnState.queue.push({
        stdout: ndjson(
          initEvent(),
          assistantEvent(["Read"]),
          assistantEvent(["Grep"]),
          assistantEvent(["Edit"]),
          resultEvent("done"),
        ),
      });
      const tool = createClaudeCodeTool(
        fakeApi({
          pluginConfig: { progressIntervalMs: 0 },
        } as Partial<OpenClawPluginApi>),
      );
      const onUpdate = vi.fn();
      await tool.execute("p6", { task: "do something" }, undefined, onUpdate);

      // The last call should include all tools seen so far.
      const lastCall = onUpdate.mock.calls[onUpdate.mock.calls.length - 1]![0];
      const text = lastCall.content[0].text as string;
      expect(text).toContain("Read");
      expect(text).toContain("Grep");
      expect(text).toContain("Edit");
    });

    it("does not emit progress when signal is aborted", async () => {
      const controller = new AbortController();
      controller.abort();
      spawnState.queue.push({
        stdout: ndjson(initEvent(), assistantEvent(["Read"]), resultEvent("done")),
      });
      const tool = createClaudeCodeTool(
        fakeApi({
          pluginConfig: { progressIntervalMs: 0 },
        } as Partial<OpenClawPluginApi>),
      );
      const onUpdate = vi.fn();
      await tool.execute("p7", { task: "do something" }, controller.signal, onUpdate);

      expect(onUpdate).not.toHaveBeenCalled();
    });

    it("includes progressKey derived from toolCallId in details", async () => {
      spawnState.queue.push({
        stdout: ndjson(initEvent(), assistantEvent(["Read"]), resultEvent("done")),
      });
      const tool = createClaudeCodeTool(
        fakeApi({
          pluginConfig: { progressIntervalMs: 0 },
        } as Partial<OpenClawPluginApi>),
      );
      const onUpdate = vi.fn();
      await tool.execute("tc_abc123", { task: "do something" }, undefined, onUpdate);

      expect(onUpdate).toHaveBeenCalled();
      const call = onUpdate.mock.calls[0]![0];
      expect(call.details.progressKey).toBe("claude_code:tc_abc123");
    });
  });
});

describe("formatElapsed", () => {
  it("formats 0ms as 0s", () => {
    expect(formatElapsed(0)).toBe("0s");
  });

  it("formats sub-minute as seconds only", () => {
    expect(formatElapsed(30_000)).toBe("30s");
  });

  it("formats exact minutes without seconds", () => {
    expect(formatElapsed(60_000)).toBe("1m");
    expect(formatElapsed(120_000)).toBe("2m");
  });

  it("formats mixed minutes and seconds", () => {
    expect(formatElapsed(90_000)).toBe("1m 30s");
    expect(formatElapsed(150_000)).toBe("2m 30s");
  });

  it("truncates sub-second precision", () => {
    expect(formatElapsed(30_500)).toBe("30s");
    expect(formatElapsed(90_999)).toBe("1m 30s");
  });
});

describe("deriveStatus", () => {
  it("returns 'analyzing files' for read-like tools", () => {
    expect(deriveStatus("Read")).toBe("analyzing files");
    expect(deriveStatus("Glob")).toBe("analyzing files");
    expect(deriveStatus("Grep")).toBe("analyzing files");
  });

  it("returns 'modifying code' for edit/write tools", () => {
    expect(deriveStatus("Edit")).toBe("modifying code");
    expect(deriveStatus("Write")).toBe("modifying code");
  });

  it("returns 'running commands' for bash/exec tools", () => {
    expect(deriveStatus("Bash")).toBe("running commands");
    expect(deriveStatus("exec")).toBe("running commands");
  });

  it("returns 'searching' for search tools", () => {
    expect(deriveStatus("WebSearch")).toBe("searching");
  });

  it("returns 'working' for unknown tools", () => {
    expect(deriveStatus("SomeCustomTool")).toBe("working");
  });
});

// ---------------------------------------------------------------------------
// Production hardening tests
// ---------------------------------------------------------------------------

describe("timeout and signal handling", () => {
  let cwdSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    cwdSpy = vi.spyOn(process, "cwd").mockReturnValue("/fake/gateway");
  });

  afterEach(() => {
    cwdSpy.mockRestore();
  });

  it("rejects with timeout error when subprocess exceeds timeoutMs", async () => {
    // Use a very short timeout (200ms minimum enforced by code) with a process that
    // hangs until killed, then emits exit on SIGTERM.
    spawnState.spawn.mockReset();
    spawnState.spawn.mockImplementation(() => {
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const child = new EventEmitter() as EventEmitter & {
        stdout: PassThrough;
        stderr: PassThrough;
        kill: (signal?: string) => boolean;
      };
      child.stdout = stdout;
      child.stderr = stderr;
      child.kill = () => true;
      stderr.end();
      // Process never exits on its own — relies on timeout.
      return child;
    });

    const tool = createClaudeCodeTool(
      fakeApi({ pluginConfig: { timeoutMs: 200 } } as Partial<OpenClawPluginApi>),
    );
    await expect(
      tool.execute("to1", { task: "slow task", timeoutMs: 1000 }),
    ).rejects.toThrow(/timed out/);
  });

  it("calls kill(SIGTERM) on timeout", async () => {
    let capturedKill: ReturnType<typeof vi.fn> | undefined;
    spawnState.spawn.mockReset();
    spawnState.spawn.mockImplementation(() => {
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const child = new EventEmitter() as EventEmitter & {
        stdout: PassThrough;
        stderr: PassThrough;
        kill: ReturnType<typeof vi.fn>;
      };
      child.stdout = stdout;
      child.stderr = stderr;
      child.kill = vi.fn(() => true);
      capturedKill = child.kill;
      stderr.end();
      return child;
    });

    const tool = createClaudeCodeTool(
      fakeApi({ pluginConfig: { timeoutMs: 200 } } as Partial<OpenClawPluginApi>),
    );
    await expect(
      tool.execute("to2", { task: "slow task", timeoutMs: 1000 }),
    ).rejects.toThrow(/timed out/);

    expect(capturedKill).toHaveBeenCalledWith("SIGTERM");
  });

  it("timeout error message mentions 'timed out'", async () => {
    spawnState.spawn.mockReset();
    spawnState.spawn.mockImplementation(() => {
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const child = new EventEmitter() as EventEmitter & {
        stdout: PassThrough;
        stderr: PassThrough;
        kill: (signal?: string) => boolean;
      };
      child.stdout = stdout;
      child.stderr = stderr;
      child.kill = () => true;
      stderr.end();
      return child;
    });

    const tool = createClaudeCodeTool(
      fakeApi({ pluginConfig: { timeoutMs: 200 } } as Partial<OpenClawPluginApi>),
    );
    await expect(
      tool.execute("to3", { task: "slow", timeoutMs: 1000 }),
    ).rejects.toThrow("claude code subprocess timed out");
  });
});

describe("max output bytes truncation", () => {
  let cwdSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    cwdSpy = vi.spyOn(process, "cwd").mockReturnValue("/fake/gateway");
  });

  afterEach(() => {
    cwdSpy.mockRestore();
  });

  it("rejects when stdout exceeds maxOutputBytes", async () => {
    // Generate output larger than the configured limit.
    const hugeOutput = "x".repeat(2048) + "\n";
    spawnState.spawn.mockReset();
    spawnState.spawn.mockImplementation(() => {
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const child = new EventEmitter() as EventEmitter & {
        stdout: PassThrough;
        stderr: PassThrough;
        kill: ReturnType<typeof vi.fn>;
      };
      child.stdout = stdout;
      child.stderr = stderr;
      child.kill = vi.fn(() => true);
      setImmediate(() => {
        stderr.end();
        stdout.end(hugeOutput);
        child.emit("exit", 0);
      });
      return child;
    });

    const tool = createClaudeCodeTool(
      fakeApi({ pluginConfig: { maxOutputBytes: 1024 } } as Partial<OpenClawPluginApi>),
    );
    await expect(tool.execute("mb1", { task: "generate lots" })).rejects.toThrow(
      /maxOutputBytes/,
    );
  });

  it("succeeds when output is within maxOutputBytes", async () => {
    const smallOutput = ndjson(initEvent(), resultEvent("ok"));
    spawnState.spawn.mockReset();
    spawnState.queue.length = 0;
    setupMockSpawn();
    spawnState.queue.push({ stdout: smallOutput });

    const tool = createClaudeCodeTool(
      fakeApi({ pluginConfig: { maxOutputBytes: 524288 } } as Partial<OpenClawPluginApi>),
    );
    const res = await tool.execute("mb2", { task: "small task" });
    expect(res.content).toMatchObject([{ type: "text", text: "ok" }]);
  });
});

describe("malformed NDJSON resilience", () => {
  let cwdSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    setupMockSpawn();
    cwdSpy = vi.spyOn(process, "cwd").mockReturnValue("/fake/gateway");
  });

  afterEach(() => {
    cwdSpy.mockRestore();
  });

  it("skips broken JSON lines without crashing", async () => {
    const stdout = [
      "this is not json",
      JSON.stringify(initEvent()),
      "{broken json",
      JSON.stringify(resultEvent("survived")),
    ].join("\n") + "\n";
    spawnState.queue.push({ stdout });

    const tool = createClaudeCodeTool(fakeApi());
    const res = await tool.execute("nj1", { task: "parse broken" });
    expect(res.content).toMatchObject([{ type: "text", text: "survived" }]);
  });

  it("parses valid events among mixed valid and invalid lines", async () => {
    const stdout = [
      JSON.stringify(initEvent("ses_mixed")),
      "<<<binary garbage>>>",
      JSON.stringify(assistantEvent(["Read"])),
      "",
      "null",
      JSON.stringify(resultEvent("mixed ok")),
    ].join("\n") + "\n";
    spawnState.queue.push({ stdout });

    const tool = createClaudeCodeTool(fakeApi());
    const res = await tool.execute("nj2", { task: "mixed input" });
    expect(res.content).toMatchObject([{ type: "text", text: "mixed ok" }]);
    expect((res.details as Record<string, unknown>).sessionId).toBe("ses_mixed");
    expect((res.details as Record<string, unknown>).toolsUsed).toContain("Read");
  });

  it("ignores empty lines in stream", async () => {
    const stdout = [
      "",
      "",
      JSON.stringify(initEvent()),
      "",
      JSON.stringify(resultEvent("empty lines ok")),
      "",
    ].join("\n") + "\n";
    spawnState.queue.push({ stdout });

    const tool = createClaudeCodeTool(fakeApi());
    const res = await tool.execute("nj3", { task: "empty lines" });
    expect(res.content).toMatchObject([{ type: "text", text: "empty lines ok" }]);
  });

  it("handles binary garbage in stdout without crashing", async () => {
    const garbage = Buffer.from([0x00, 0x01, 0xff, 0xfe, 0x80, 0x90]).toString("utf8");
    const stdout = garbage + "\n" + JSON.stringify(resultEvent("after garbage")) + "\n";
    spawnState.queue.push({ stdout });

    const tool = createClaudeCodeTool(fakeApi());
    const res = await tool.execute("nj4", { task: "garbage input" });
    expect(res.content).toMatchObject([{ type: "text", text: "after garbage" }]);
  });
});

describe("environment variable stripping", () => {
  let cwdSpy: ReturnType<typeof vi.spyOn>;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    setupMockSpawn();
    cwdSpy = vi.spyOn(process, "cwd").mockReturnValue("/fake/gateway");
    originalEnv = { ...process.env };
  });

  afterEach(() => {
    cwdSpy.mockRestore();
    process.env = originalEnv;
  });

  it("strips CLAUDE_CODE_* vars from subprocess env", async () => {
    process.env.CLAUDE_CODE_SESSION = "some_session";
    process.env.CLAUDE_CODE_ENTRYPOINT = "/usr/bin/claude";
    process.env.CLAUDE_CODE_CUSTOM = "value";
    spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });

    const tool = createClaudeCodeTool(fakeApi());
    await tool.execute("env1", { task: "do something" });

    const [, , options] = spawnState.spawn.mock.calls[0] ?? [];
    const env = options.env as Record<string, string | undefined>;
    expect(env.CLAUDE_CODE_SESSION).toBeUndefined();
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
    expect(env.CLAUDE_CODE_CUSTOM).toBeUndefined();
  });

  it("strips CLAUDECODE var from subprocess env", async () => {
    process.env.CLAUDECODE = "1";
    spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });

    const tool = createClaudeCodeTool(fakeApi());
    await tool.execute("env2", { task: "do something" });

    const [, , options] = spawnState.spawn.mock.calls[0] ?? [];
    const env = options.env as Record<string, string | undefined>;
    expect(env.CLAUDECODE).toBeUndefined();
  });

  it("strips NODE_OPTIONS with --inspect from subprocess env", async () => {
    process.env.NODE_OPTIONS = "--inspect --max-old-space-size=4096";
    spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });

    const tool = createClaudeCodeTool(fakeApi());
    await tool.execute("env3", { task: "do something" });

    const [, , options] = spawnState.spawn.mock.calls[0] ?? [];
    const env = options.env as Record<string, string | undefined>;
    expect(env.NODE_OPTIONS).toBeUndefined();
  });

  it("preserves non-Claude env vars", async () => {
    process.env.MY_CUSTOM_VAR = "keep_me";
    process.env.PATH = "/usr/bin";
    spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });

    const tool = createClaudeCodeTool(fakeApi());
    await tool.execute("env4", { task: "do something" });

    const [, , options] = spawnState.spawn.mock.calls[0] ?? [];
    const env = options.env as Record<string, string | undefined>;
    expect(env.MY_CUSTOM_VAR).toBe("keep_me");
    expect(env.PATH).toBe("/usr/bin");
  });
});

describe("security edge cases", () => {
  let cwdSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    setupMockSpawn();
    cwdSpy = vi.spyOn(process, "cwd").mockReturnValue("/fake/gateway");
  });

  afterEach(() => {
    cwdSpy.mockRestore();
  });

  it("rejects workdir with traversal components like foo/../../etc", async () => {
    const tool = createClaudeCodeTool(fakeApi());
    await expect(
      tool.execute("sec1", { task: "do something", workdir: "foo/../../etc" }),
    ).rejects.toThrow("workdir must stay within the gateway working directory");
  });

  it("does not crash or escape sandbox with null bytes in workdir", async () => {
    spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });
    const tool = createClaudeCodeTool(fakeApi());
    // Null bytes in paths are unusual but should not break the sandbox.
    // The path resolves within the gateway cwd, so it proceeds normally.
    const res = await tool.execute("sec2", { task: "do something", workdir: "foo\x00bar" });
    const [, , options] = spawnState.spawn.mock.calls[0] ?? [];
    // Must still be within the gateway directory.
    expect((options.cwd as string).startsWith("/fake/gateway")).toBe(true);
    expect(res.content).toMatchObject([{ type: "text", text: "ok" }]);
  });

  it("passes shell metacharacters in task safely without interpretation", async () => {
    spawnState.queue.push({ stdout: ndjson(initEvent(), resultEvent("ok")) });
    const dangerousTask = "$(rm -rf /) && `whoami` | cat /etc/passwd; echo pwned";
    const tool = createClaudeCodeTool(fakeApi());
    await tool.execute("sec3", { task: dangerousTask });

    // The task should be passed as a single argv element, not interpreted by shell.
    const [, argv] = spawnState.spawn.mock.calls[0] ?? [];
    const taskIdx = (argv as string[]).indexOf("-p");
    expect((argv as string[])[taskIdx + 1]).toBe(dangerousTask);
    // stdio: ["ignore", "pipe", "pipe"] means no shell interpretation.
  });
});

describe("concurrent execution", () => {
  let cwdSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    setupMockSpawn();
    cwdSpy = vi.spyOn(process, "cwd").mockReturnValue("/fake/gateway");
  });

  afterEach(() => {
    cwdSpy.mockRestore();
  });

  it("runs multiple tool calls independently with separate subprocesses", async () => {
    spawnState.queue.push(
      { stdout: ndjson(initEvent("ses_a"), resultEvent("result_a")) },
      { stdout: ndjson(initEvent("ses_b"), resultEvent("result_b")) },
    );

    const tool = createClaudeCodeTool(fakeApi());
    const [resA, resB] = await Promise.all([
      tool.execute("conc1", { task: "task a" }),
      tool.execute("conc2", { task: "task b" }),
    ]);

    expect(spawnState.spawn).toHaveBeenCalledTimes(2);
    expect(resA.content).toMatchObject([{ type: "text", text: "result_a" }]);
    expect(resB.content).toMatchObject([{ type: "text", text: "result_b" }]);
    expect((resA.details as Record<string, unknown>).sessionId).toBe("ses_a");
    expect((resB.details as Record<string, unknown>).sessionId).toBe("ses_b");
  });

  it("isolates env between concurrent calls", async () => {
    spawnState.queue.push(
      { stdout: ndjson(initEvent(), resultEvent("ok1")) },
      { stdout: ndjson(initEvent(), resultEvent("ok2")) },
    );

    const tool = createClaudeCodeTool(fakeApi());
    await Promise.all([
      tool.execute("iso1", { task: "task 1" }),
      tool.execute("iso2", { task: "task 2" }),
    ]);

    // Each call should have spawned with its own env copy.
    const [, , opts1] = spawnState.spawn.mock.calls[0] ?? [];
    const [, , opts2] = spawnState.spawn.mock.calls[1] ?? [];
    expect(opts1.env).toBeDefined();
    expect(opts2.env).toBeDefined();
    // They should be separate object references (spread copy).
    expect(opts1.env).not.toBe(opts2.env);
  });
});

describe("output format edge cases", () => {
  let cwdSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    setupMockSpawn();
    cwdSpy = vi.spyOn(process, "cwd").mockReturnValue("/fake/gateway");
  });

  afterEach(() => {
    cwdSpy.mockRestore();
  });

  it("handles very large result text (> 100KB)", async () => {
    const largeText = "A".repeat(120_000);
    spawnState.queue.push({
      stdout: ndjson(initEvent(), resultEvent(largeText)),
    });

    const tool = createClaudeCodeTool(fakeApi());
    const res = await tool.execute("big1", { task: "generate large output" });
    const text = (res.content as Array<{ text: string }>)[0]!.text;
    expect(text).toHaveLength(120_000);
    expect(text).toBe(largeText);
  });

  it("preserves Unicode and emoji in result text", async () => {
    const unicodeText = "Hello \u4e16\u754c \ud83d\ude80 caf\u00e9 \u00fc\u00f6\u00e4 \ud83c\udf1f \u2764\ufe0f";
    spawnState.queue.push({
      stdout: ndjson(initEvent(), resultEvent(unicodeText)),
    });

    const tool = createClaudeCodeTool(fakeApi());
    const res = await tool.execute("uni1", { task: "unicode task" });
    const text = (res.content as Array<{ text: string }>)[0]!.text;
    expect(text).toBe(unicodeText);
  });
});
