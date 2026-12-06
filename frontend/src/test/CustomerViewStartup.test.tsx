import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  requestLargeOrderApproval: vi.fn(),
  refreshOrder: vi.fn(),
  customerArchiveOrder: vi.fn(),
  fetchCustomerArchivedOrders: vi.fn(),
  callStaff: vi.fn(),
  useWebSocket: vi.fn(),
}));

vi.mock("@/lib/api", () => mocks);
vi.mock("@/lib/startupDiagnostics", () => ({
  classifyStartupFailure: vi.fn(() => "unknown"),
  reportCustomerStartup: vi.fn(),
}));
vi.mock("@/lib/useWebSocket", () => ({ useWebSocket: mocks.useWebSocket }));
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

  it("offers an in-page retry after menu loading fails", async () => {
    mocks.fetchMenu
      .mockRejectedValueOnce(new Error("network unavailable"))
      .mockResolvedValueOnce([{
        id: 2,
        name: "Recovered menu item",
        description: "Loaded after retry",
        price: 8,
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
    mocks.fetchTable.mockReturnValue(new Promise(() => {}));
    mocks.fetchPublicSettings.mockResolvedValue({});
    mocks.fetchCategories.mockResolvedValue([]);
    mocks.fetchPublicPatterns.mockResolvedValue([]);

    render(
      <CustomerView
        qrCode={`table-${"b".repeat(64)}`}
        tableStorageKey={`table-${"b".repeat(64)}`}
        notify={vi.fn()}
      />,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't load the menu");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Recovered menu item")).toBeInTheDocument();
  });

  it("keeps table verification failures visible with an in-page retry", async () => {
    mocks.fetchMenu.mockResolvedValue([]);
    mocks.fetchTable
      .mockRejectedValueOnce(new Error("network unavailable"))
      .mockResolvedValueOnce({ id: 5, table_number: "5" });
    mocks.fetchActiveOrdersForTable.mockResolvedValue([]);
    mocks.fetchMyFeedback.mockResolvedValue([]);
    mocks.fetchPublicSettings.mockResolvedValue({});
    mocks.fetchCategories.mockResolvedValue([]);
    mocks.fetchPublicPatterns.mockResolvedValue([]);

    render(
      <CustomerView
        qrCode={`table-${"c".repeat(64)}`}
        tableStorageKey={`table-${"c".repeat(64)}`}
        notify={vi.fn()}
      />,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't connect this table");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(screen.queryByText("Couldn't connect this table")).not.toBeInTheDocument();
    });
    expect(mocks.fetchTable).toHaveBeenCalledTimes(2);
  });

  it("adds recommended items and shows their combined cart quantity on item cards", async () => {
    mocks.fetchMenu.mockResolvedValue([{
      id: 3,
      name: "Ah Ma Curry",
      description: "A test menu item",
      price: 8,
      category_id: 1,
      category_name: "Mains",
      image_url: "/ah-ma-curry.jpg",
      is_available: true,
      is_popular: false,
      is_promo: false,
      promo_label: null,
      promo_affects_price: false,
      promo_discount_percent: null,
      option_groups: [],
    }]);
    mocks.fetchTable.mockReturnValue(new Promise(() => {}));
    mocks.fetchPublicSettings.mockResolvedValue({});
    mocks.fetchCategories.mockResolvedValue([]);
    mocks.fetchPublicPatterns.mockResolvedValue([]);

    render(
      <CustomerView
        qrCode={`table-${"d".repeat(64)}`}
        tableStorageKey={`table-${"d".repeat(64)}`}
        notify={vi.fn()}
      />,
    );

    const recommendedCardHeading = (await screen.findAllByRole("heading", { name: "Ah Ma Curry" }))[0];
    const recommendedCard = recommendedCardHeading.closest("article");
    if (!recommendedCard) throw new Error("Recommended menu card was not rendered.");

    const addButton = within(recommendedCard).getByRole("button", { name: "Add Ah Ma Curry" });
    fireEvent.click(addButton);
    fireEvent.click(addButton);
    fireEvent.click(addButton);

    await waitFor(() => {
      expect(screen.getAllByRole("status", { name: "3 in cart" })).toHaveLength(2);
    });
    expect(within(recommendedCard).getByRole("status", { name: "3 in cart" })).toHaveTextContent("3");
  });

  it("allows a bounded direct quantity entry for exceptional-order review", async () => {
    mocks.fetchMenu.mockResolvedValue([{
      id: 8,
      name: "Bulk order dish",
      description: "A test menu item",
      price: 8,
      category_id: 1,
      category_name: "Mains",
      image_url: "/bulk-order-dish.jpg",
      is_available: true,
      is_popular: false,
      is_promo: false,
      promo_label: null,
      promo_affects_price: false,
      promo_discount_percent: null,
      option_groups: [],
    }]);
    mocks.fetchRecommendations.mockResolvedValue([]);
    mocks.fetchTable.mockResolvedValue({ id: 8, table_number: "8" });
    mocks.fetchActiveOrdersForTable.mockResolvedValue([]);
    mocks.fetchMyFeedback.mockResolvedValue([]);
    mocks.fetchPublicSettings.mockResolvedValue({});
    mocks.fetchCategories.mockResolvedValue([]);
    mocks.fetchPublicPatterns.mockResolvedValue([]);

    render(
      <CustomerView
        qrCode={`table-${"f".repeat(64)}`}
        tableStorageKey={`table-${"f".repeat(64)}`}
        notify={vi.fn()}
      />,
    );

    const itemHeading = (await screen.findAllByRole("heading", { name: "Bulk order dish" }))[0];
    const itemCard = itemHeading.closest("article");
    if (!itemCard) throw new Error("Bulk order menu card was not rendered.");
    fireEvent.click(within(itemCard).getByRole("button", { name: "Add Bulk order dish" }));
    fireEvent.click(await screen.findByRole("button", { name: /View Cart/ }));

    const quantity = await screen.findByRole("spinbutton", { name: "Quantity for Bulk order dish" });
    fireEvent.change(quantity, { target: { value: "200" } });

    expect(quantity).toHaveValue(200);
    expect(quantity).toHaveAttribute("max", "1000");
  });

  it("keeps unavailable items in the full menu but excludes them from featured sections", async () => {
    mocks.fetchMenu.mockResolvedValue([{
      id: 4,
      name: "Sold-out soup",
      description: "A test menu item",
      price: 8,
      category_id: 1,
      category_name: "Mains",
      image_url: "/sold-out-soup.jpg",
      is_available: false,
      is_sold_out: true,
      is_popular: false,
      is_promo: false,
      promo_label: null,
      promo_affects_price: false,
      promo_discount_percent: null,
      option_groups: [],
    }]);
    mocks.fetchTable.mockReturnValue(new Promise(() => {}));
    mocks.fetchPublicSettings.mockResolvedValue({});
    mocks.fetchCategories.mockResolvedValue([]);
    mocks.fetchPublicPatterns.mockResolvedValue([]);

    render(
      <CustomerView
        qrCode={`table-${"e".repeat(64)}`}
        tableStorageKey={`table-${"e".repeat(64)}`}
        notify={vi.fn()}
      />,
    );

    const heading = await screen.findByRole("heading", { name: "Sold-out soup" });
    const card = heading.closest("li");
    if (!card) throw new Error("Sold-out full-menu item was not rendered.");

    expect(card).toHaveClass("sold-out-item-card");
    expect(screen.queryByRole("heading", { name: "Recommended" })).not.toBeInTheDocument();
    const stamp = within(card).getByRole("img", { name: "Sold Out" });
    expect(stamp).toHaveClass("sold-out-stamp");
    const stampImage = stamp.querySelector("img");
    expect(stampImage).toHaveAttribute("src", "/sold-out-stamp.png");
    expect(stampImage).toHaveClass("w-[87.5%]", "max-w-[12.5rem]");
    expect(card).not.toHaveTextContent("Sold Out");
    const addButton = within(card).getByRole("button", { name: "Sold Out Sold-out soup" });
    expect(addButton).toBeDisabled();
    fireEvent.click(addButton);

    expect(screen.queryByRole("status", { name: "1 in cart" })).not.toBeInTheDocument();
    expect(mocks.fetchPublicSettings).toHaveBeenCalled();
    expect(mocks.fetchMenu).toHaveBeenCalledWith(true, expect.any(Number));
  });

  it("refreshes customer featured sections immediately after a settings update event", async () => {
    mocks.fetchMenu.mockResolvedValue([{
      id: 42,
      name: "Live featured soup",
      description: "A test menu item",
      price: 12,
      category_id: 1,
      category_name: "Mains",
      image_url: "/featured-soup.jpg",
      is_available: true,
      is_popular: false,
      is_promo: false,
      promo_label: null,
      promo_affects_price: false,
      promo_discount_percent: null,
      option_groups: [],
    }]);
    mocks.fetchTable.mockReturnValue(new Promise(() => {}));
    mocks.fetchCategories.mockResolvedValue([]);
    mocks.fetchPublicPatterns.mockResolvedValue([]);
    mocks.fetchPublicSettings
      .mockResolvedValueOnce({
        customer_featured_sections: {
          chef_favorites: { visible: false, item_ids: [] },
          hot_deals: { visible: false, item_ids: [] },
          recommended: { visible: true, item_ids: [42] },
        },
      })
      .mockResolvedValueOnce({
        customer_featured_sections: {
          chef_favorites: { visible: false, item_ids: [] },
          hot_deals: { visible: false, item_ids: [] },
          recommended: { visible: false, item_ids: [42] },
        },
      });

    render(
      <CustomerView
        qrCode={`table-${"e".repeat(64)}`}
        tableStorageKey={`table-${"e".repeat(64)}`}
        notify={vi.fn()}
      />,
    );

    expect(await screen.findByRole("heading", { name: "Recommended" })).toBeInTheDocument();
    const settingsUpdateHandler = mocks.useWebSocket.mock.calls[0]?.[1] as
      | ((event: { type: "SETTINGS_UPDATE"; payload: { key: string } }) => void)
      | undefined;
    expect(settingsUpdateHandler).toBeTypeOf("function");

    act(() => {
      settingsUpdateHandler?.({
        type: "SETTINGS_UPDATE",
        payload: { key: "customer_featured_sections" },
      });
    });

    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: "Recommended" })).not.toBeInTheDocument();
    });
    expect(mocks.fetchPublicSettings).toHaveBeenCalledTimes(2);
  });
});
