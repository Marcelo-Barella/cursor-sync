import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

const appendLineMock = vi.hoisted(() => vi.fn());

vi.mock("../src/diagnostics.js", () => ({
  getLogger: () => ({ appendLine: appendLineMock, show: vi.fn() }),
}));

import {
  resetSqlite3CliSafeFlagCacheForTests,
  resolveSubprocessCommand,
  sqlite3CliArgs,
  sqlite3CliSupportsSafeFlag,
} from "../src/os-runtime.js";

const posixOnly = process.platform === "win32" ? describe.skip : describe;

function writeFakeSqlite3(dir: string, safeSupported: boolean): string {
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, "sqlite3");
  const body = safeSupported
    ? '#!/bin/sh\necho "3.46.1 2024-08-13 fake"\nexit 0\n'
    : '#!/bin/sh\necho "sqlite3: Error: unknown option: -safe" >&2\nexit 1\n';
  fs.writeFileSync(target, body);
  fs.chmodSync(target, 0o755);
  return target;
}

function loggedLines(): string[] {
  return appendLineMock.mock.calls.map((call) => String(call[0]));
}

posixOnly("F5: sqlite3 -safe probe", () => {
  let tmp: string;
  let savedPath: string | undefined;
  let savedHome: string | undefined;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cursor-sync-safe-probe-"));
    savedPath = process.env.PATH;
    savedHome = process.env.HOME;
    appendLineMock.mockClear();
    resetSqlite3CliSafeFlagCacheForTests();
  });

  afterEach(() => {
    process.env.PATH = savedPath;
    process.env.HOME = savedHome;
    resetSqlite3CliSafeFlagCacheForTests();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("uses -safe when the CLI on PATH supports it", async () => {
    const bin = path.join(tmp, "bin");
    writeFakeSqlite3(bin, true);
    process.env.PATH = bin;

    expect(sqlite3CliSupportsSafeFlag()).toBe(true);
    expect(sqlite3CliArgs(["-json", ":memory:", "select 1"])).toEqual([
      "-safe",
      "-json",
      ":memory:",
      "select 1",
    ]);
    await vi.waitFor(() =>
      expect(loggedLines().some((line) => line.includes("supports -safe (3.46.1"))).toBe(true)
    );
    expect(loggedLines().some((line) => line.includes("does not support -safe"))).toBe(false);
  });

  it("skips a non-executable file and a directory named sqlite3 earlier on PATH", () => {
    const nonExec = path.join(tmp, "nonexec");
    fs.mkdirSync(nonExec);
    fs.writeFileSync(path.join(nonExec, "sqlite3"), "not a program");
    fs.chmodSync(path.join(nonExec, "sqlite3"), 0o644);
    const dirShadow = path.join(tmp, "dirshadow");
    fs.mkdirSync(path.join(dirShadow, "sqlite3"), { recursive: true });
    const bin = path.join(tmp, "bin");
    const real = writeFakeSqlite3(bin, true);
    process.env.PATH = [nonExec, dirShadow, bin].join(path.delimiter);

    expect(resolveSubprocessCommand("sqlite3")).toBe(real);
    expect(sqlite3CliArgs(["x"])[0]).toBe("-safe");
  });

  it("expands a ~/ PATH entry", () => {
    const home = path.join(tmp, "home");
    const real = writeFakeSqlite3(path.join(home, "bin"), true);
    process.env.HOME = home;
    process.env.PATH = "~/bin";

    expect(resolveSubprocessCommand("sqlite3")).toBe(real);
    expect(sqlite3CliSupportsSafeFlag()).toBe(true);
  });

  it("reports a missing CLI as not found instead of unsupported", async () => {
    const empty = path.join(tmp, "empty");
    fs.mkdirSync(empty);
    process.env.PATH = empty;

    expect(sqlite3CliSupportsSafeFlag()).toBe(false);
    await vi.waitFor(() =>
      expect(loggedLines().some((line) => line.includes("sqlite3 CLI not found on PATH"))).toBe(
        true
      )
    );
    expect(loggedLines().some((line) => line.includes("does not support -safe"))).toBe(false);
  });

  it("re-probes after the CLI appears instead of caching the missing result", () => {
    const bin = path.join(tmp, "bin");
    fs.mkdirSync(bin);
    process.env.PATH = bin;
    expect(sqlite3CliSupportsSafeFlag()).toBe(false);

    writeFakeSqlite3(bin, true);
    expect(sqlite3CliSupportsSafeFlag()).toBe(true);
  });

  it("logs exit status and stderr when the CLI rejects -safe", async () => {
    const bin = path.join(tmp, "bin");
    writeFakeSqlite3(bin, false);
    process.env.PATH = bin;

    expect(sqlite3CliSupportsSafeFlag()).toBe(false);
    expect(sqlite3CliArgs(["x"])).toEqual(["x"]);
    await vi.waitFor(() =>
      expect(
        loggedLines().some((line) =>
          line.includes("does not support -safe (exit 1: sqlite3: Error: unknown option: -safe)")
        )
      ).toBe(true)
    );
  });

  const systemSqlite3 = ["/usr/bin/sqlite3", "/usr/local/bin/sqlite3"].find((candidate) =>
    fs.existsSync(candidate)
  );
  const withSystemSqlite3 = systemSqlite3 ? it : it.skip;

  withSystemSqlite3("matches a shell run of the real sqlite3 -safe -version", () => {
    const dir = path.dirname(systemSqlite3 as string);
    process.env.PATH = dir;
    const shell = spawnSync("sh", ["-c", "sqlite3 -safe -version"], {
      env: { PATH: dir },
      encoding: "utf-8",
    });
    expect(sqlite3CliSupportsSafeFlag()).toBe(shell.status === 0);
  });
});
