import { describe, expect, it } from "vitest";
import { isStaleAssetLoadError } from "./staleAssetErrors";

describe("isStaleAssetLoadError", () => {
  it("recognizes missing dynamic chunks and module scripts", () => {
    expect(isStaleAssetLoadError(
      "Failed to fetch dynamically imported module: http://localhost:5000/assets/MenuTab-oldhash.js",
    )).toBe(true);
    expect(isStaleAssetLoadError("Importing a module script failed.")).toBe(true);
  });

  it("does not suppress unrelated application errors", () => {
    expect(isStaleAssetLoadError("Cannot read properties of undefined")).toBe(false);
  });
});
