import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    writable: true,
    value: vi.fn(),
  });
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

    expect(await screen.findAllByText("Quick-to-load soup")).not.toHaveLength(0);
  });

  it("opens the customer guide from navigation and filters topics by their help content", async () => {
    mocks.fetchMenu.mockResolvedValue([]);
    mocks.fetchTable.mockResolvedValue({ id: 9, table_number: "9" });
    mocks.fetchActiveOrdersForTable.mockResolvedValue([]);
    mocks.fetchMyFeedback.mockResolvedValue([]);
    mocks.fetchPublicSettings.mockResolvedValue({});
    mocks.fetchCategories.mockResolvedValue([]);
    mocks.fetchPublicPatterns.mockResolvedValue([]);

    render(
      <CustomerView
        qrCode={`table-${"g".repeat(64)}`}
        tableStorageKey={`table-${"g".repeat(64)}`}
        notify={vi.fn()}
      />,
    );

    let helpButton = await screen.findByRole("button", { name: "Help" });
    expect(document.getElementById("customer-sticky-header")).toContainElement(helpButton);
    for (const tabName of ["Menu", "Orders", "Feedback"]) {
      fireEvent.click(screen.getByRole("button", { name: tabName }));
      helpButton = await screen.findByRole("button", { name: "Help" });
      if (tabName === "Menu") {
        expect(document.getElementById("customer-sticky-header")).toContainElement(helpButton);
      } else {
        expect(helpButton.closest("nav")).not.toBeNull();
      }
    }

    fireEvent.click(helpButton);
    expect(await screen.findByRole("heading", { name: "Customer Instruction Guide" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Starting at your table" })).toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "Search instructions..." }), {
      target: { value: "allergies" },
    });

    expect(screen.getByRole("button", { name: "Customizing items & reviewing your cart" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Starting at your table" })).not.toBeInTheDocument();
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

    expect(await screen.findAllByText("Recovered menu item")).not.toHaveLength(0);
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

    const recommendedHeading = await screen.findByRole("heading", { name: "Recommended" });
    const recommendedCards = recommendedHeading.closest(".section-head")?.nextElementSibling;
    if (!(recommendedCards instanceof HTMLElement)) throw new Error("Recommended menu cards were not rendered.");

    const addButton = within(recommendedCards).getByRole("button", { name: "Add Ah Ma Curry" });
    fireEvent.click(addButton);
    fireEvent.click(addButton);
    fireEvent.click(addButton);

    await waitFor(() => {
      expect(within(recommendedCards).getByRole("status", { name: "3 in cart" })).toHaveTextContent("3");
    });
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

    fireEvent.click(await screen.findByRole("button", { name: "Menu" }));
    const addButton = (await screen.findAllByRole("button", { name: "Add Bulk order dish" }))
      .find((button) => button.classList.contains("whitespace-nowrap"));
    if (!addButton) throw new Error("Full menu Add button was not rendered.");
    expect(addButton).toHaveClass("shrink-0", "whitespace-nowrap");
    fireEvent.click(addButton);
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
          chef_favorites: { visible: true, item_ids: [42] },
          hot_deals: { visible: true, item_ids: [42] },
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

    expect(await screen.findByRole("heading", { name: "Chef's Favorites" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Hot Deals" })).toBeInTheDocument();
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
      expect(screen.queryByRole("heading", { name: "Chef's Favorites" })).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Hot Deals" })).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Recommended" })).not.toBeInTheDocument();
    });
    expect(mocks.fetchPublicSettings).toHaveBeenCalledTimes(2);
  });

  it("keeps the sticky header stable when the remaining scroll range is short", async () => {
    mocks.fetchMenu.mockResolvedValue([]);
    mocks.fetchTable.mockReturnValue(new Promise(() => {}));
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
    await screen.findByRole("button", { name: "Help" });

    const scrollElement = document.getElementById("main-scroll");
    const stickyHeader = document.getElementById("customer-sticky-header");
    if (!scrollElement || !stickyHeader) throw new Error("Customer scroll area or sticky header was not rendered.");
    let scrollHeight = 560;
    Object.defineProperty(scrollElement, "clientHeight", { configurable: true, value: 500 });
    Object.defineProperty(scrollElement, "scrollHeight", {
      configurable: true,
      get: () => scrollHeight,
    });

    scrollElement.scrollTop = 50;
    fireEvent.scroll(scrollElement);
    expect(stickyHeader.className).toContain("pt-4 pb-3");

    scrollHeight = 610;
    fireEvent.scroll(scrollElement);
    await waitFor(() => expect(stickyHeader.className).toContain("pt-2 pb-2"));

    scrollHeight = 560;
    scrollElement.scrollTop = 60;
    fireEvent.scroll(scrollElement);
    fireEvent.scroll(scrollElement);
    expect(stickyHeader.className).toContain("pt-2 pb-2");
  });

  it("sorts the customer menu by item name in ascending and descending order", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    mocks.fetchMenu.mockResolvedValue([
      {
        id: 2,
        name: "Zebra Soup",
        description: "A test menu item",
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
      },
      {
        id: 1,
        name: "Apple Soup",
        description: "A test menu item",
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
      },
    ]);
    mocks.fetchTable.mockReturnValue(new Promise(() => {}));
    mocks.fetchPublicSettings.mockResolvedValue({});
    mocks.fetchCategories.mockResolvedValue([]);
    mocks.fetchPublicPatterns.mockResolvedValue([]);

    render(
      <CustomerView
        qrCode={`table-${"g".repeat(64)}`}
        tableStorageKey={`table-${"g".repeat(64)}`}
        notify={vi.fn()}
      />,
    );

    const menuAnchor = document.getElementById("menu-anchor");
    expect(await screen.findByText("Apple Soup")).toBeInTheDocument();
    if (!menuAnchor) throw new Error("Customer menu was not rendered.");
    const itemNames = () =>
      [...menuAnchor.querySelectorAll("li[role='button']")]
        .map((item) => item.textContent ?? "")
        .filter((text) => text.includes("Apple Soup") || text.includes("Zebra Soup"));

    const sortMenu = screen.getByRole("combobox", { name: "Sort menu items" });
    fireEvent.click(sortMenu);
    fireEvent.click(await screen.findByRole("option", { name: "Name (A to Z)" }));
    await waitFor(() => {
      expect(itemNames().map((text) => text.includes("Apple Soup") ? "Apple Soup" : "Zebra Soup"))
        .toEqual(["Apple Soup", "Zebra Soup"]);
    });

    fireEvent.click(sortMenu);
    fireEvent.click(await screen.findByRole("option", { name: "Name (Z to A)" }));
    await waitFor(() => {
      expect(itemNames().map((text) => text.includes("Apple Soup") ? "Apple Soup" : "Zebra Soup"))
        .toEqual(["Zebra Soup", "Apple Soup"]);
    });
  });

  it("sorts customer orders by creation date in either direction", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollTo = vi.fn();
    mocks.fetchMenu.mockResolvedValue([]);
    mocks.fetchTable.mockResolvedValue({ id: 9, table_number: "9" });
    mocks.fetchActiveOrdersForTable.mockResolvedValue([
      {
        id: 2,
        status: "queue",
        table_number: "9",
        total_price: 8,
        created_at: "2026-03-01T10:00:00Z",
        items: [],
      },
      {
        id: 1,
        status: "queue",
        table_number: "9",
        total_price: 8,
        created_at: "2026-01-01T10:00:00Z",
        items: [],
      },
    ]);
    mocks.fetchMyFeedback.mockResolvedValue([]);
    mocks.fetchPublicSettings.mockResolvedValue({});
    mocks.fetchCategories.mockResolvedValue([]);
    mocks.fetchPublicPatterns.mockResolvedValue([]);

    render(
      <CustomerView
        qrCode={`table-${"h".repeat(64)}`}
        tableStorageKey={`table-${"h".repeat(64)}`}
        notify={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Orders" }));
    await screen.findByRole("heading", { name: "#2" });
    const ticketNumbers = () =>
      [...document.querySelectorAll("#main-scroll h2")]
        .map((heading) => heading.textContent?.trim() ?? "")
        .filter((text) => /^#\d+$/.test(text));

    expect(ticketNumbers()).toEqual(["#2", "#1"]);
    const sortOrders = screen.getByRole("combobox", { name: "Sort orders by date" });
    fireEvent.click(sortOrders);
    fireEvent.click(await screen.findByRole("option", { name: "Oldest first" }));
    await waitFor(() => expect(ticketNumbers()).toEqual(["#1", "#2"]));

    fireEvent.click(sortOrders);
    fireEvent.click(await screen.findByRole("option", { name: "Newest first" }));
    await waitFor(() => expect(ticketNumbers()).toEqual(["#2", "#1"]));
  });
});
