import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CustomerView } from "@/components/garden/CustomerView";
import "@/i18n";

const mocks = vi.hoisted(() => ({
  fetchMenu: vi.fn(),
  fetchTable: vi.fn(),
  fetchPublicSettings: vi.fn(),
  fetchCategories: vi.fn(),
  fetchPublicPatterns: vi.fn(),
  fetchActiveOrdersForTable: vi.fn(),
  fetchMyFeedback: vi.fn(),
  fetchRecommendations: vi.fn(),
  placeOrder: vi.fn(),
  refreshOrder: vi.fn(),
  customerArchiveOrder: vi.fn(),
  fetchCustomerArchivedOrders: vi.fn(),
  callStaff: vi.fn(),
}));

vi.mock("@/lib/api", () => mocks);
vi.mock("@/lib/useWebSocket", () => ({ useWebSocket: vi.fn() }));
vi.mock("@/components/garden/SettingsModal", () => ({ SettingsModal: () => null }));
vi.mock("@/components/garden/GardenAtmosphere", () => ({ DragonflyMark: () => null }));

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.clearAllMocks();
});

describe("customer ordering startup", () => {
  it("renders menu items without waiting for table verification or optional display data", async () => {
    let resolveMenu: ((items: Array<Record<string, unknown>>) => void) | undefined;
    mocks.fetchMenu.mockReturnValue(new Promise((resolve) => {
      resolveMenu = resolve;
    }));
    mocks.fetchTable.mockReturnValue(new Promise(() => {}));
    mocks.fetchPublicSettings.mockReturnValue(new Promise(() => {}));
    mocks.fetchCategories.mockReturnValue(new Promise(() => {}));
    mocks.fetchPublicPatterns.mockReturnValue(new Promise(() => {}));

    render(
      <CustomerView
        qrCode={`table-${"a".repeat(64)}`}
        tableStorageKey={`table-${"a".repeat(64)}`}
        notify={vi.fn()}
      />,
    );

    resolveMenu?.([{
      id: 1,
      name: "Quick-to-load soup",
      description: "A test menu item",
      price: 12,
      category_id: 1,
      category_name: "Mains",
      image_url: null,
      is_available: true,
      is_popular: false,
      is_promo: false,
      promo_label: null,
      promo_affects_price: false,
      promo_discount_percent: null,
      option_groups: [],
    }]);

    expect(await screen.findByText("Quick-to-load soup")).toBeInTheDocument();
  });
});
