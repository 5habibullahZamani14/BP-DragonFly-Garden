import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CustomerFeaturedSectionsManager } from "@/components/garden/management/MenuTab";
import type { MenuItem } from "@/lib/api";
import "@/i18n";

const mocks = vi.hoisted(() => ({
  fetchSettings: vi.fn(),
  updateSetting: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    fetchSettings: mocks.fetchSettings,
    updateSetting: mocks.updateSetting,
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const items: MenuItem[] = [
  {
    id: 1,
    name: "Herbal Soup",
    description: "Soup",
    price: 10,
    category_id: 1,
    category_name: "Mains",
    image_url: "/soup.jpg",
    is_available: true,
    is_popular: true,
    is_promo: false,
    promo_label: null,
    promo_affects_price: false,
    promo_discount_percent: null,
  },
  {
    id: 2,
    name: "Garden Rice",
    description: "Rice",
    price: 8,
    category_id: 1,
    category_name: "Mains",
    image_url: "/rice.jpg",
    is_available: true,
    is_popular: false,
    is_promo: false,
    promo_label: null,
    promo_affects_price: false,
    promo_discount_percent: null,
  },
];

describe("customer featured section manager", () => {
  it("reloads saved choices when another manager updates the sections", async () => {
    mocks.fetchSettings
      .mockResolvedValueOnce({
        customer_featured_sections: {
          chef_favorites: { visible: true, item_ids: [1] },
          hot_deals: { visible: true, item_ids: [] },
          recommended: { visible: true, item_ids: [] },
        },
      })
      .mockResolvedValueOnce({
        customer_featured_sections: {
          chef_favorites: { visible: false, item_ids: [2] },
          hot_deals: { visible: true, item_ids: [] },
          recommended: { visible: true, item_ids: [] },
        },
      });

    const { rerender } = render(
      <CustomerFeaturedSectionsManager items={items} menuLoading={false} settingsRefreshVersion={0} />,
    );

    await waitFor(() => {
      expect(screen.getByRole("switch", { name: "Show Chef's Favorites" })).toBeChecked();
    });

    rerender(
      <CustomerFeaturedSectionsManager items={items} menuLoading={false} settingsRefreshVersion={1} />,
    );

    await waitFor(() => {
      expect(screen.getByRole("switch", { name: "Show Chef's Favorites" })).not.toBeChecked();
      expect(screen.getAllByRole("checkbox", { name: "Garden Rice" })[0]).toBeChecked();
      expect(screen.getAllByRole("checkbox", { name: "Herbal Soup" })[0]).not.toBeChecked();
    });
    expect(mocks.fetchSettings).toHaveBeenCalledTimes(2);
  });

  it("reloads saved choices when another manager updates the sections", async () => {
    mocks.fetchSettings
      .mockResolvedValueOnce({
        customer_featured_sections: {
          chef_favorites: { visible: true, item_ids: [1] },
          hot_deals: { visible: true, item_ids: [] },
          recommended: { visible: true, item_ids: [] },
        },
      })
      .mockResolvedValueOnce({
        customer_featured_sections: {
          chef_favorites: { visible: false, item_ids: [2] },
          hot_deals: { visible: true, item_ids: [] },
          recommended: { visible: true, item_ids: [] },
        },
      });

    const { rerender } = render(
      <CustomerFeaturedSectionsManager items={items} menuLoading={false} settingsRefreshVersion={0} />,
    );

    await waitFor(() => {
      expect(screen.getByRole("switch", { name: "Show Chef's Favorites" })).toBeChecked();
    });

    rerender(
      <CustomerFeaturedSectionsManager items={items} menuLoading={false} settingsRefreshVersion={1} />,
    );

    await waitFor(() => {
      expect(screen.getByRole("switch", { name: "Show Chef's Favorites" })).not.toBeChecked();
      expect(screen.getAllByRole("checkbox", { name: "Garden Rice" })[0]).toBeChecked();
      expect(screen.getAllByRole("checkbox", { name: "Herbal Soup" })[0]).not.toBeChecked();
    });
    expect(mocks.fetchSettings).toHaveBeenCalledTimes(2);
  });

  it("lets a manager choose featured items, toggle a section, and save the configuration", async () => {
    mocks.fetchSettings.mockResolvedValue({
      customer_featured_sections: {
        chef_favorites: { visible: true, item_ids: [1] },
        hot_deals: { visible: true, item_ids: [] },
        recommended: { visible: true, item_ids: [] },
      },
    });
    mocks.updateSetting.mockResolvedValue({ success: true });

    render(<CustomerFeaturedSectionsManager items={items} menuLoading={false} />);

    await screen.findAllByRole("checkbox", { name: "Garden Rice" });
    fireEvent.click(screen.getByRole("switch", { name: "Show Chef's Favorites" }));
    fireEvent.click(screen.getAllByRole("checkbox", { name: "Garden Rice" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(mocks.updateSetting).toHaveBeenCalledWith("customer_featured_sections", {
        chef_favorites: { visible: false, item_ids: [1, 2] },
        hot_deals: { visible: true, item_ids: [] },
        recommended: { visible: true, item_ids: [1, 2] },
      });
    });
  });

  it("chooses available defaults when saving visible empty sections", async () => {
    mocks.fetchSettings.mockResolvedValue({
      customer_featured_sections: {
        chef_favorites: { visible: false, item_ids: [] },
        hot_deals: { visible: true, item_ids: [] },
        recommended: { visible: false, item_ids: [] },
      },
    });
    mocks.updateSetting.mockResolvedValue({ success: true });

    render(<CustomerFeaturedSectionsManager items={items} menuLoading={false} />);
    await screen.findAllByRole("checkbox", { name: "Garden Rice" });
    fireEvent.click(screen.getByRole("switch", { name: "Show Chef's Favorites" }));
    fireEvent.click(screen.getByRole("switch", { name: "Show Picked For You / Recommended" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(mocks.updateSetting).toHaveBeenCalledWith("customer_featured_sections", {
        chef_favorites: { visible: true, item_ids: [1] },
        hot_deals: { visible: true, item_ids: [] },
        recommended: { visible: true, item_ids: [1, 2] },
      });
    });
  });

  it("explains when a section is disabled or has no available selected items", async () => {
    mocks.fetchSettings.mockResolvedValue({
      customer_featured_sections: {
        chef_favorites: { visible: false, item_ids: [1] },
        hot_deals: { visible: true, item_ids: [3] },
        recommended: { visible: true, item_ids: [2] },
      },
    });
    const soldOutItem: MenuItem = {
      ...items[0],
      id: 3,
      name: "Sold-out soup",
      is_sold_out: true,
    };

    render(
      <CustomerFeaturedSectionsManager
        items={[...items, soldOutItem]}
        menuLoading={false}
      />,
    );

    expect(await screen.findByText(
      "This section is off and will not appear on the customer home page.",
    )).toBeInTheDocument();
    expect(screen.getByText(
      "This section is on, but none of its selected items are available. Sold-out or unavailable items are automatically hidden.",
    )).toBeInTheDocument();
    expect(screen.getByText(
      "This section is on and has available items selected.",
    )).toBeInTheDocument();
  });
});
