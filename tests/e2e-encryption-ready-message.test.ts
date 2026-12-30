import { describe, expect, it } from "vitest";
import { SYNC_ENCRYPTION_READY_MESSAGE } from "../src/e2e/commands.js";

describe("passphrase-ready toast", () => {
  it("fits a toast without truncation", () => {
    expect(SYNC_ENCRYPTION_READY_MESSAGE).toBe("Encryption ready. Next push encrypts.");
    expect(SYNC_ENCRYPTION_READY_MESSAGE.length).toBeLessThanOrEqual(40);
  });
});
