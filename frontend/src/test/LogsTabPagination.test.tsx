import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LogsTab } from "@/components/garden/management/LogsTab";
import type { LogEntry } from "@/lib/api";

const apiMocks = vi.hoisted(() => ({
  fetchLogs: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  fetchLogs: apiMocks.fetchLogs,
}));

vi.mock("@/lib/useWebSocket", () => ({
  useWebSocket: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Grand Archive pagination", () => {
  it("jumps directly to the requested audit page", async () => {
    const logs: LogEntry[] = Array.from({ length: 101 }, (_, index) => ({
      id: index + 1,
      timestamp: "2026-12-09T12:00:00Z",
      category: "SYSTEM",
      action: "record_created",
      actor_name: `Actor ${index + 1}`,
      target_name: `Target ${index + 1}`,
    }));
    apiMocks.fetchLogs.mockResolvedValue(logs);

    render(<LogsTab />);

    const pageJumps = await screen.findAllByLabelText("m.logs.goToPage");
    const pageJump = pageJumps[0];
    fireEvent.change(pageJump, { target: { value: "3" } });
    fireEvent.submit(pageJump.closest("form")!);

    const table = document.querySelector("table");
    if (!table) throw new Error("The audit table was not rendered.");
    expect(await within(table).findByText("Target 101")).toBeInTheDocument();
    expect(within(table).queryByText("Target 1")).not.toBeInTheDocument();
  });
});
