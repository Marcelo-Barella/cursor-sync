import { spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({
      inspect: () => ({}),
    }),
  },
}));

const appendLineMock = vi.hoisted(() => vi.fn());
const spawnCaptureMock = vi.hoisted(() => vi.fn());

vi.mock("../src/diagnostics.js", () => ({
  getLogger: () => ({ appendLine: appendLineMock }),
}));

vi.mock("../src/os-runtime.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/os-runtime.js")>();
  return {
    ...actual,
    spawnPython3Capture: (...args: unknown[]) => spawnCaptureMock(...args),
  };
});

import {
  logTransportChatFailure,
  runPythonBundleInspect,
  runPythonDiskImport,
  runPythonExportDiskKvSnapshot,
  summarizePythonFailureOutput,
} from "../src/chat-transport-scripts.js";
import {
  PYTHON_OUTPUT_MAX_CHARS,
  PYTHON_OUTPUT_MAX_LINES,
  PYTHON_OUTPUT_MAX_LINE_CHARS,
  boundPythonOutputTail,
  createBoundedRedactedLineLog,
  redactPythonOutput,
} from "../src/python-output-redaction.js";

const repoRoot = process.cwd();
const FAKE_TOKEN = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
const FAKE_PAT = "github_pat_" + "11ABCDEFG0123456789_abcdefghijklmnop";
const hasPython3 = spawnSync("python3", ["-c", "import sqlite3"]).status === 0;

let savedHome: string | undefined;
let fakeHome = "";

type SpawnOptions = { log?: (line: string) => void };

function mockPythonRun(result: { exitCode: number; stdout: string; stderr: string }): void {
  spawnCaptureMock.mockImplementation(async (opts: SpawnOptions) => {
    for (const line of `${result.stderr}\n${result.stdout}`.trim().split("\n")) {
      if (line.trim()) {
        opts.log?.(line);
      }
    }
    return result;
  });
}

function loggedLines(): string[] {
  return appendLineMock.mock.calls.map((call) => String(call[0]));
}

function tracebackFixture(): string {
  return [
    "Traceback (most recent call last):",
    `  File "${fakeHome}/.cursor/extensions/cursor-sync/resources/transport-chat/scripts/cursor_chat_io.py", line 12, in <module>`,
    "    main()",
    `  File "${fakeHome}/proj/cursor_chat_io_bundle.py", line 400, in merge_state_db`,
    `    token=${FAKE_TOKEN} Authorization: Bearer abc.def.ghi`,
    `sqlite3.OperationalError: unable to open database file: ${fakeHome}/.config/Cursor/User/globalStorage/state.vscdb`,
  ].join("\n");
}

beforeEach(async () => {
  appendLineMock.mockReset();
  spawnCaptureMock.mockReset();
  savedHome = process.env.HOME;
  fakeHome = await fs.mkdtemp(path.join(os.tmpdir(), "cs-stderr-home-"));
  process.env.HOME = fakeHome;
});

afterEach(async () => {
  process.env.HOME = savedHome;
  await fs.rm(fakeHome, { recursive: true, force: true });
});

describe("redactPythonOutput", () => {
  it("replaces the user home with ~ and masks tokens and secrets", () => {
    const out = redactPythonOutput(
      [
        `open ${fakeHome}/.cursor/chats/x/store.db`,
        `"${fakeHome}"`,
        `using ${FAKE_TOKEN} and ${FAKE_PAT}`,
        "Authorization: Bearer abc.def.ghi",
        "password=hunter2 passphrase: 'correct horse' api_key=xyz",
      ].join("\n")
    );
    expect(out).not.toContain(fakeHome);
    expect(out).toContain("open ~/.cursor/chats/x/store.db");
    expect(out).toContain('"~"');
    expect(out).not.toContain(FAKE_TOKEN);
    expect(out).not.toContain(FAKE_PAT);
    expect(out).toContain("using [REDACTED_TOKEN] and [REDACTED_TOKEN]");
    expect(out).not.toContain("abc.def.ghi");
    expect(out).not.toContain("hunter2");
    expect(out).not.toContain("correct horse");
    expect(out).toContain("api_key=[REDACTED]");
  });

  it("does not rewrite sibling directories that only share the home prefix", () => {
    expect(redactPythonOutput(`${fakeHome}-other/file`)).toBe(`${fakeHome}-other/file`);
  });
});

describe("boundPythonOutputTail", () => {
  it("keeps the last lines within the line, per-line and total character limits", () => {
    const text = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
    const bounded = boundPythonOutputTail(text);
    expect(bounded.totalLines).toBe(200);
    expect(bounded.truncated).toBe(true);
    expect(bounded.lines).toHaveLength(PYTHON_OUTPUT_MAX_LINES);
    expect(bounded.lines.at(-1)).toBe("line 199");

    const long = boundPythonOutputTail("x".repeat(PYTHON_OUTPUT_MAX_LINE_CHARS * 3));
    expect(long.lines[0]).toBe(`${"x".repeat(PYTHON_OUTPUT_MAX_LINE_CHARS)}...`);

    const wide = boundPythonOutputTail(
      Array.from({ length: 50 }, () => "y".repeat(PYTHON_OUTPUT_MAX_LINE_CHARS)).join("\n")
    );
    expect(wide.lines.join("").length).toBeLessThanOrEqual(PYTHON_OUTPUT_MAX_CHARS);
    expect(wide.truncated).toBe(true);
  });
});

describe("createBoundedRedactedLineLog", () => {
  it("stops streaming after the line limit and reports how many lines were omitted", () => {
    const log = vi.fn();
    const lineLog = createBoundedRedactedLineLog(log, "p: ");
    for (let i = 0; i < PYTHON_OUTPUT_MAX_LINES + 15; i++) {
      lineLog.line(`${fakeHome}/l${i}`);
    }
    lineLog.finish();
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines).toHaveLength(PYTHON_OUTPUT_MAX_LINES + 1);
    expect(lines[0]).toBe("p: ~/l0");
    expect(lines.at(-1)).toBe("p: 15 more line(s) omitted");
  });
});

describe("transport-chat failures surface redacted, bounded stderr in the output channel", () => {
  it("runPythonDiskImport logs a labeled stderr block with the traceback when Python fails", async () => {
    const filler = Array.from({ length: 120 }, (_, i) => `progress ${i}`).join("\n");
    mockPythonRun({ exitCode: 1, stdout: "[FAIL] global.composerHeaders missing\n", stderr: `${filler}\n${tracebackFixture()}\n` });

    const outcome = await runPythonDiskImport({
      bundlePath: path.join(fakeHome, "bundle.json"),
      workspaceFolder: fakeHome,
      extensionPath: repoRoot,
    });

    expect(outcome.ok).toBe(false);
    const lines = loggedLines();
    const all = lines.join("\n");
    expect(all).not.toContain(fakeHome);
    expect(all).not.toContain(FAKE_TOKEN);
    expect(all).not.toContain("abc.def.ghi");
    expect(all).toMatch(/chat_io import: exited with code 1; stderr \(redacted, last \d+ of 126 lines\):/);
    expect(all).toContain("chat_io import stderr| Traceback (most recent call last):");
    expect(all).toContain(
      "chat_io import stderr| sqlite3.OperationalError: unable to open database file: ~/.config/Cursor/User/globalStorage/state.vscdb"
    );
    expect(lines.filter((l) => l.includes("chat_io import stderr| ")).length).toBeLessThanOrEqual(
      PYTHON_OUTPUT_MAX_LINES
    );
    expect(lines.filter((l) => /\] chat_io: /.test(l)).length).toBe(PYTHON_OUTPUT_MAX_LINES + 1);
    expect(all).toMatch(/chat_io: \d+ more line\(s\) omitted/);

    const summary = summarizePythonFailureOutput(outcome.stderr, outcome.stdout);
    expect(summary).toContain("sqlite3.OperationalError: unable to open database file: ~/");
    expect(summary).toContain("[FAIL] global.composerHeaders missing");
    expect(summary).not.toContain(fakeHome);
    expect(summary).not.toContain(FAKE_TOKEN);
    expect(summary.split("\n").length).toBeLessThanOrEqual(8);
  });

  it("uses the caller's log when one is passed", async () => {
    mockPythonRun({ exitCode: 2, stdout: "", stderr: "error: bundle unreadable\n" });
    const log = vi.fn();
    await runPythonBundleInspect({ bundlePath: "/x.json", extensionPath: repoRoot, log });
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines).toContain("chat_io inspect: exited with code 2; stderr (redacted, 1 lines):");
    expect(lines).toContain("chat_io inspect stderr| error: bundle unreadable");
    expect(appendLineMock).not.toHaveBeenCalled();
  });

  it("says stderr was empty and shows stdout failure lines instead", () => {
    const log = vi.fn();
    logTransportChatFailure(log, "chat_io import", 3, "", `ok\n[FAIL] store.db: ${fakeHome}/x\n`);
    expect(log.mock.calls.map((c) => String(c[0]))).toEqual([
      "chat_io import: exited with code 3; stderr was empty",
      "chat_io import stdout| [FAIL] store.db: ~/x",
    ]);
  });

  it("logs nothing extra when Python succeeds", async () => {
    mockPythonRun({ exitCode: 0, stdout: "sidebar_merged=true\n", stderr: "" });
    await runPythonDiskImport({ bundlePath: "/b.json", workspaceFolder: "/w", extensionPath: repoRoot });
    expect(loggedLines().some((l) => l.includes("exited with code"))).toBe(false);
  });

  it("runPythonExportDiskKvSnapshot no longer fails silently", async () => {
    spawnCaptureMock.mockResolvedValue({ exitCode: 1, stdout: "", stderr: tracebackFixture() });
    const snap = await runPythonExportDiskKvSnapshot({
      globalDbPath: path.join(fakeHome, "state.vscdb"),
      conversationId: "cid",
      extensionPath: repoRoot,
    });
    expect(snap).toBeNull();
    const all = loggedLines().join("\n");
    expect(all).toContain("chat_io diskKv export: exited with code 1; stderr (redacted, 6 lines):");
    expect(all).not.toContain(fakeHome);
    expect(all).not.toContain(FAKE_TOKEN);
  });

  it.skipIf(!hasPython3)(
    "a real cursor_chat_io.py traceback reaches the output channel redacted",
    async () => {
      const actual = await vi.importActual<typeof import("../src/os-runtime.js")>(
        "../src/os-runtime.js"
      );
      spawnCaptureMock.mockImplementation(actual.spawnPython3Capture);
      const bundlePath = path.join(fakeHome, "broken-bundle.json");
      await fs.writeFile(bundlePath, "{not json", "utf8");

      const outcome = await runPythonDiskImport({
        bundlePath,
        workspaceFolder: fakeHome,
        extensionPath: repoRoot,
        pythonCommand: "python3",
      });

      expect(outcome.ok).toBe(false);
      expect(outcome.stderr).toContain("Traceback (most recent call last):");
      const all = loggedLines().join("\n");
      expect(all).toMatch(/chat_io import: exited with code [1-9]\d*; stderr \(redacted, /);
      expect(all).toContain("chat_io import stderr| Traceback (most recent call last):");
      expect(all).toMatch(/chat_io import stderr\| json\.decoder\.JSONDecodeError: /);
      expect(summarizePythonFailureOutput(outcome.stderr, outcome.stdout)).toMatch(
        /^json\.decoder\.JSONDecodeError: /m
      );
    },
    30_000
  );
});
