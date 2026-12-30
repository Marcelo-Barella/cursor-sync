import { beforeEach, describe, expect, it, vi } from "vitest";

const configRef = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));
const executeCommandMock = vi.hoisted(() => vi.fn());
const showInformationMessageMock = vi.hoisted(() => vi.fn());
const showWarningMessageMock = vi.hoisted(() => vi.fn());
const installedRef = vi.hoisted(() => ({ ids: [] as string[] }));

vi.mock("vscode", () => ({
  ExtensionKind: { UI: 1, Workspace: 2 },
  extensions: {
    get all() {
      return installedRef.ids.map((id) => ({ id, packageJSON: { version: "1.0.0" } }));
    },
  },
  workspace: {
    getConfiguration: () => ({
      get: <T>(key: string, defaultValue?: T) =>
        (key in configRef.values ? configRef.values[key] : defaultValue) as T,
    }),
  },
  commands: { executeCommand: executeCommandMock },
  window: {
    showInformationMessage: showInformationMessageMock,
    showWarningMessage: showWarningMessageMock,
  },
}));

const LIST = JSON.stringify([
  { id: "EditorConfig.EditorConfig", version: "0.16.4" },
  { id: "mechatroner.rainbow-csv", version: "3.12.0" },
]);

const logger = { appendLine: vi.fn() } as unknown as import("vscode").OutputChannel;

describe("applySyncedExtensionList", () => {
  beforeEach(() => {
    configRef.values = {};
    installedRef.ids = ["mechatroner.rainbow-csv"];
    executeCommandMock.mockReset().mockResolvedValue(undefined);
    showInformationMessageMock.mockReset().mockResolvedValue(undefined);
    showWarningMessageMock.mockReset().mockResolvedValue(undefined);
  });

  it("installs missing extensions when autoInstall is on (default)", async () => {
    const { applySyncedExtensionList } = await import("../src/extensions.js");
    await applySyncedExtensionList(LIST, logger);
    expect(executeCommandMock).toHaveBeenCalledWith(
      "workbench.extensions.installExtension",
      "EditorConfig.EditorConfig"
    );
    expect(executeCommandMock).toHaveBeenCalledTimes(1);
    expect(showWarningMessageMock).not.toHaveBeenCalled();
  });

  it("offers Install instead of installing when autoInstall is off", async () => {
    configRef.values = { "syncExtensions.autoInstall": false };
    showInformationMessageMock.mockResolvedValue("Install");
    const { applySyncedExtensionList } = await import("../src/extensions.js");
    await applySyncedExtensionList(LIST, logger);
    expect(showInformationMessageMock).toHaveBeenCalledWith(
      expect.stringContaining("EditorConfig.EditorConfig"),
      "Install"
    );
    await vi.waitFor(() =>
      expect(executeCommandMock).toHaveBeenCalledWith(
        "workbench.extensions.installExtension",
        "EditorConfig.EditorConfig"
      )
    );
  });

  it("does not uninstall extras unless confirmed", async () => {
    installedRef.ids = ["mechatroner.rainbow-csv", "EditorConfig.EditorConfig", "local.only"];
    showWarningMessageMock.mockResolvedValue("No");
    const { applySyncedExtensionList } = await import("../src/extensions.js");
    await applySyncedExtensionList(LIST, logger);
    expect(showWarningMessageMock).toHaveBeenCalledTimes(1);
    expect(executeCommandMock).not.toHaveBeenCalled();
  });

  it("ignores content that is not an extension list", async () => {
    const { applySyncedExtensionList } = await import("../src/extensions.js");
    await applySyncedExtensionList("{not json", logger);
    await applySyncedExtensionList(JSON.stringify({ id: "x" }), logger);
    expect(executeCommandMock).not.toHaveBeenCalled();
    expect(showWarningMessageMock).not.toHaveBeenCalled();
  });
});
