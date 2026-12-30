import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

vi.mock("vscode", () => import("./__mocks__/vscode.js"));

describe("macOS platform paths", () => {
  const originalPlatform = process.platform;
  const originalEnv = { ...process.env };
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cursor-sync-macos-"));
    Object.defineProperty(process, "platform", { value: "darwin" });
  });

  afterEach(async () => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
    process.env = { ...originalEnv };
    await fs.rm(tmpRoot, { recursive: true, force: true });
    vi.resetModules();
  });

  it("resolveUserHomeDir stays on HOME when CURSOR_DOT_DIR is set", async () => {
    process.env["HOME"] = path.join(tmpRoot, "home");
    process.env["CURSOR_DOT_DIR"] = path.join(tmpRoot, "alt-dot");
    const { resolveUserHomeDir } = await import("../src/sync-roots.js");
    expect(resolveUserHomeDir()).toBe(path.join(tmpRoot, "home"));
  });

  it("realpath containment accepts /var vs /private/var for missing files", async () => {
    const cursorUser = path.join(tmpRoot, "User");
    await fs.mkdir(cursorUser, { recursive: true });
    const { resolveSyncRootsRealpaths, isRealpathInsideRoot } = await import(
      "../src/app-config-sync-path-safety.js"
    );
    const { realpathNearestExisting } = await import(
      "../src/app-config-sync-path-safety.js"
    );
    const resolved = await resolveSyncRootsRealpaths({
      cursorUser,
      dotCursor: path.join(tmpRoot, ".cursor"),
    });
    const missing = path.join(cursorUser, "settings.json");
    const nearest = await realpathNearestExisting(missing);
    expect(isRealpathInsideRoot(nearest, resolved.cursorUserReal)).toBe(true);
    const logicalMissing = path.resolve(missing);
    if (logicalMissing !== nearest) {
      expect(isRealpathInsideRoot(logicalMissing, resolved.cursorUserReal)).toBe(
        false
      );
    }
  });

  it("treats case-mismatched sync roots as inside on darwin", async () => {
    const cursorUser = path.join(tmpRoot, "User");
    await fs.mkdir(cursorUser, { recursive: true });
    await fs.writeFile(path.join(cursorUser, "settings.json"), "{}");
    const { pathHasUnsafeComponentBelowRoot, resolveSyncRootsRealpaths } =
      await import("../src/app-config-sync-path-safety.js");
    const resolved = await resolveSyncRootsRealpaths({
      cursorUser,
      dotCursor: path.join(tmpRoot, ".cursor"),
    });
    const mismatched = path.join(tmpRoot, "user", "settings.json");
    const unsafe = await pathHasUnsafeComponentBelowRoot(
      mismatched,
      cursorUser,
      resolved.cursorUserReal
    );
    expect(unsafe).toBe(false);
  });

  it("removeEmptyParentDirs stops at sync root when path casing differs", async () => {
    const cursorUser = path.join(tmpRoot, "User");
    const nestedDir = path.join(cursorUser, "snippets", "pkg");
    const filePath = path.join(nestedDir, "orphan.json");
    await fs.mkdir(nestedDir, { recursive: true });
    await fs.writeFile(filePath, "{}");
    await fs.unlink(filePath);
    const { removeEmptyParentDirsWithinRoot, resolveSyncRootsRealpaths } = await import(
      "../src/app-config-sync-path-safety.js"
    );
    const resolved = await resolveSyncRootsRealpaths({
      cursorUser,
      dotCursor: path.join(tmpRoot, ".cursor"),
    });
    const rootVariant = path.join(tmpRoot, "user");
    await removeEmptyParentDirsWithinRoot(filePath, rootVariant, resolved.cursorUserReal);
    await expect(fs.stat(cursorUser)).resolves.toBeDefined();
    await expect(fs.access(path.join(cursorUser, "snippets", "pkg"))).rejects.toThrow();
  });

  it("activation watcher matches workspace folders across case and realpath", async () => {
    const workspace = path.join(tmpRoot, "Repo");
    await fs.mkdir(workspace, { recursive: true });
    const { activationWorkspaceMatches } = await import(
      "../src/chat-import-activate-watcher.js"
    );
    const folders = [{ uri: { fsPath: workspace } }] as unknown as Parameters<
      typeof activationWorkspaceMatches
    >[1];
    expect(activationWorkspaceMatches(workspace, folders)).toBe(true);
    expect(
      activationWorkspaceMatches(path.join(tmpRoot, "repo"), folders)
    ).toBe(true);
    const realWorkspace = await fs.realpath(workspace);
    expect(activationWorkspaceMatches(realWorkspace, folders)).toBe(true);
  });

  it("scheduled enumeration reads macOS Application Support user files", async () => {
    const home = path.join(tmpRoot, "home");
    const cursorUser = path.join(
      home,
      "Library",
      "Application Support",
      "Cursor",
      "User"
    );
    const dotCursor = path.join(home, ".cursor");
    await fs.mkdir(cursorUser, { recursive: true });
    await fs.mkdir(path.join(dotCursor, "rules"), { recursive: true });
    await fs.writeFile(path.join(cursorUser, "settings.json"), '{"macos":true}');
    await fs.writeFile(path.join(dotCursor, "rules", "mac.mdc"), "rule");
    process.env["HOME"] = home;
    delete process.env["CURSOR_DOT_DIR"];

    const { resolveSyncRoots, enumerateSyncFiles } = await import("../src/paths.js");
    const roots = resolveSyncRoots("darwin");
    expect(roots.cursorUser).toBe(cursorUser);
    const mockContext = {
      globalStorageUri: {
        fsPath: path.join(cursorUser, "globalStorage", "ext"),
      },
    } as unknown as import("vscode").ExtensionContext;
    const files = await enumerateSyncFiles(mockContext, roots);
    const keys = files.map((f) => f.relativeSyncKey);
    expect(keys).toContain("cursor-user/settings.json");
    expect(keys).toContain("dot-cursor/rules/mac.mdc");
    const settings = files.find((f) => f.relativeSyncKey === "cursor-user/settings.json");
    expect(settings?.absolutePath).toBe(path.join(cursorUser, "settings.json"));
  });

  it("denylist matches Cookies case-insensitively on darwin", async () => {
    const home = path.join(tmpRoot, "home");
    const cursorUser = path.join(
      home,
      "Library",
      "Application Support",
      "Cursor",
      "User"
    );
    await fs.mkdir(path.join(cursorUser, "snippets"), { recursive: true });
    await fs.mkdir(path.join(home, ".cursor"), { recursive: true });
    await fs.writeFile(path.join(cursorUser, "snippets", "cookies.json"), "secret");
    await fs.writeFile(path.join(cursorUser, "snippets", "ok.json"), "{}");
    process.env["HOME"] = home;
    const { enumerateSyncFiles, resolveSyncRoots } = await import("../src/paths.js");
    const roots = resolveSyncRoots("darwin");
    const mockContext = {
      globalStorageUri: {
        fsPath: path.join(cursorUser, "globalStorage", "ext"),
      },
    } as unknown as import("vscode").ExtensionContext;
    const files = await enumerateSyncFiles(mockContext, roots);
    const keys = files.map((f) => f.relativeSyncKey);
    expect(keys).toContain("cursor-user/snippets/ok.json");
    expect(keys).not.toContain("cursor-user/snippets/cookies.json");
  });

  it("denylist excludes *.db and *.DB on darwin while keeping .vscdb names eligible", async () => {
    const home = path.join(tmpRoot, "home");
    const cursorUser = path.join(
      home,
      "Library",
      "Application Support",
      "Cursor",
      "User"
    );
    await fs.mkdir(path.join(cursorUser, "snippets"), { recursive: true });
    await fs.mkdir(path.join(home, ".cursor", "skills", "coding"), { recursive: true });
    await fs.writeFile(path.join(cursorUser, "snippets", "ok.json"), "{}");
    await fs.writeFile(path.join(cursorUser, "snippets", "cache.db"), "db");
    await fs.writeFile(path.join(cursorUser, "snippets", "CACHE.DB"), "db");
    await fs.writeFile(path.join(cursorUser, "snippets", "cache.db-wal"), "wal");
    await fs.writeFile(path.join(cursorUser, "snippets", "cache.db-journal"), "journal");
    await fs.writeFile(path.join(cursorUser, "snippets", "state.vscdb"), "vscdb");
    await fs.writeFile(path.join(home, ".cursor", "skills", "coding", "notes.db"), "db");
    await fs.writeFile(path.join(home, ".cursor", "skills", "coding", "SKILL.md"), "skill");
    process.env["HOME"] = home;
    const { enumerateSyncFiles, resolveSyncRoots, isSyncKeyExcludedByConfig, getSyncEnumerationConfig } =
      await import("../src/paths.js");
    const roots = resolveSyncRoots("darwin");
    const mockContext = {
      globalStorageUri: {
        fsPath: path.join(cursorUser, "globalStorage", "ext"),
      },
    } as unknown as import("vscode").ExtensionContext;
    const files = await enumerateSyncFiles(mockContext, roots);
    const keys = files.map((f) => f.relativeSyncKey);
    expect(keys).toContain("cursor-user/snippets/ok.json");
    expect(keys).toContain("cursor-user/snippets/state.vscdb");
    expect(keys).toContain("dot-cursor/skills/coding/SKILL.md");
    expect(keys).not.toContain("cursor-user/snippets/cache.db");
    expect(keys).not.toContain("cursor-user/snippets/CACHE.DB");
    expect(keys).not.toContain("cursor-user/snippets/cache.db-wal");
    expect(keys).not.toContain("cursor-user/snippets/cache.db-journal");
    expect(keys).not.toContain("dot-cursor/skills/coding/notes.db");
    const enumConfig = getSyncEnumerationConfig(mockContext);
    expect(isSyncKeyExcludedByConfig("cursor-user/snippets/cache.db", enumConfig)).toBe(true);
    expect(isSyncKeyExcludedByConfig("cursor-user/snippets/CACHE.DB", enumConfig)).toBe(true);
    expect(isSyncKeyExcludedByConfig("cursor-user/snippets/state.vscdb", enumConfig)).toBe(false);
  });
});
