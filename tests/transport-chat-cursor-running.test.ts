import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const scriptsDir = path.join(process.cwd(), "resources", "transport-chat", "scripts");

function cursorRunningWithProcesses(commandLines: readonly string[]): boolean {
  const py = [
    "import json, re, subprocess, sys",
    `sys.path.insert(0, ${JSON.stringify(scriptsDir)})`,
    "import transport_chat",
    "processes = json.loads(sys.argv[1])",
    "def fake_run(cmd, **kwargs):",
    "    pattern = cmd[2]",
    "    if cmd[1] == '-x':",
    "        hit = any(p.rsplit('/', 1)[-1] == pattern for p in processes)",
    "    else:",
    "        hit = any(re.search(pattern, p) for p in processes)",
    "    return subprocess.CompletedProcess(cmd, 0 if hit else 1)",
    "transport_chat.subprocess.run = fake_run",
    "print(json.dumps(transport_chat.cursor_running()))",
  ].join("\n");
  const res = spawnSync("python3", ["-B", "-c", py, JSON.stringify(commandLines)], {
    encoding: "utf-8",
  });
  expect(res.stderr).toBe("");
  expect(res.status).toBe(0);
  return JSON.parse(res.stdout) as boolean;
}

describe.runIf(process.platform !== "win32")("transport_chat.py cursor_running", () => {
  it.each([
    ["Linux binary", "/usr/share/cursor/cursor"],
    ["Linux AppImage", "/home/u/Apps/cursor.AppImage --no-sandbox"],
    ["macOS app", "/Applications/Cursor.app/Contents/MacOS/Cursor"],
    [
      "macOS helper, when the main process is a pgrep ancestor",
      "/Applications/Cursor.app/Contents/Frameworks/Cursor Helper (Renderer).app/Contents/MacOS/Cursor Helper (Renderer) --type=renderer",
    ],
    ["macOS Nightly", "/Applications/Cursor Nightly.app/Contents/MacOS/Cursor Nightly"],
  ])("detects %s", (_label, commandLine) => {
    expect(cursorRunningWithProcesses([commandLine])).toBe(true);
  });

  it("ignores the macOS CursorUIViewService system process", () => {
    expect(
      cursorRunningWithProcesses([
        "/System/Library/PrivateFrameworks/TextInputUIMacHelper.framework/Versions/A/XPCServices/CursorUIViewService.xpc/Contents/MacOS/CursorUIViewService",
      ])
    ).toBe(false);
  });
});
