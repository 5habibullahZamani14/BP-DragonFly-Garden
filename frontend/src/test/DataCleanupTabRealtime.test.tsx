import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DataCleanupTab } from "@/components/garden/management/DataCleanupTab";
import "@/i18n";

const mocks = vi.hoisted(() => ({
  fetchDataCleanupDatasets: vi.fn(),
  fetchDataCleanupRecords: vi.fn(),
  deleteDataCleanupRecords: vi.fn(),
  useWebSocket: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  fetchDataCleanupDatasets: mocks.fetchDataCleanupDatasets,
  fetchDataCleanupRecords: mocks.fetchDataCleanupRecords,
  deleteDataCleanupRecords: mocks.deleteDataCleanupRecords,
}));
vi.mock("@/lib/useWebSocket", () => ({ useWebSocket: mocks.useWebSocket }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("data cleanup real-time refresh", () => {
  it("reloads the open records list when another user changes data", async () => {
    mocks.fetchDataCleanupDatasets.mockResolvedValue({
      datasets: [{ key: "orders", label: "Orders", impact: "Order records", dateFilter: false, filters: {} }],
    });
    mocks.fetchDataCleanupRecords.mockResolvedValue({
      dataset: "orders",
      label: "Orders",
      impact: "Order records",
      filters: {},
      rows: [],
      total: 0,
      page: 1,
      pageSize: 50,
    });

    render(<DataCleanupTab />);
    await waitFor(() => {
      expect(mocks.fetchDataCleanupRecords).toHaveBeenCalledTimes(1);
    });

    const refreshHandler = mocks.useWebSocket.mock.calls[0]?.[1] as (() => void) | undefined;
    expect(refreshHandler).toBeTypeOf("function");
    act(() => refreshHandler?.());

    await waitFor(() => {
      expect(mocks.fetchDataCleanupRecords).toHaveBeenCalledTimes(2);
    });
  });
});
