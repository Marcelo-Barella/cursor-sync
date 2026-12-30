const GENERATED_ARTIFACT_DIRS = new Set(["__pycache__"]);
const GENERATED_ARTIFACT_FILES = new Set([".ds_store"]);
const GENERATED_ARTIFACT_SUFFIXES = [".pyc", ".pyo"];

export const PULL_OVERWRITE_PICKER_PLACEHOLDER =
  "Checked files will overwrite local copies. Uncheck local-only edits to keep.";

export function isGeneratedSyncArtifactPath(relativePath: string): boolean {
  const parts = relativePath.split(/[\\/]/).filter((part) => part.length > 0);
  const fileName = parts[parts.length - 1]?.toLowerCase();
  if (!fileName) {
    return false;
  }
  if (parts.slice(0, -1).some((dir) => GENERATED_ARTIFACT_DIRS.has(dir.toLowerCase()))) {
    return true;
  }
  return (
    GENERATED_ARTIFACT_FILES.has(fileName) ||
    GENERATED_ARTIFACT_SUFFIXES.some((suffix) => fileName.endsWith(suffix))
  );
}

export function withoutGeneratedSyncArtifacts<T>(files: Record<string, T>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(files).filter(([key]) => !isGeneratedSyncArtifactPath(key))
  );
}
