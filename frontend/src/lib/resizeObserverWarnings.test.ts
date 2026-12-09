import { describe, expect, it } from "vitest";
import { isResizeObserverLoopWarning } from "./resizeObserverWarnings";

describe("ResizeObserver warning classification", () => {
  it("recognizes the browser's non-actionable ResizeObserver loop warnings", () => {
    expect(isResizeObserverLoopWarning("ResizeObserver loop completed with undelivered notifications.")).toBe(true);
    expect(isResizeObserverLoopWarning("ResizeObserver loop limit exceeded")).toBe(true);
  });

  it("does not suppress other runtime errors", () => {
    expect(isResizeObserverLoopWarning("TypeError: Cannot read properties of undefined")).toBe(false);
  });
});
