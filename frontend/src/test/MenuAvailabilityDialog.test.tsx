import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MenuAvailabilityDialog } from "@/components/garden/MenuAvailabilityDialog";
import type { MenuItem } from "@/lib/api";
import "@/i18n";

const mocks = vi.hoisted(() => ({
  fetchMenu: vi.fn(),
  setPaymentMenuItemAvailability: vi.fn(),
}));

vi.mock("@/lib/api", () => mocks);
vi.mock("@/lib/useWebSocket", () => ({ useWebSocket: vi.fn() }));
vi.mock("@/lib/safeConsole", () => ({ safeConsoleError: vi.fn() }));

const menuItems: MenuItem[] = [
  {
    id: 1,
    name: "Curry",
    description: "",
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
  },
  {
    id: 2,
    name: "Green tea",
    description: "",
    price: 4,
    category_id: 2,
    category_name: "Drinks",
    image_url: null,
    is_available: false,
    is_popular: false,
    is_promo: false,
    promo_label: null,
    promo_affects_price: false,
    promo_discount_percent: null,
  },
];

const renderDialog = (notify = vi.fn()) => {
  render(
    <MenuAvailabilityDialog
      qrCode="payment-session"
      open
      onOpenChange={vi.fn()}
      notify={notify}
    />,
  );
  return notify;
};

describe("MenuAvailabilityDialog", () => {
  beforeEach(() => {
    mocks.fetchMenu.mockResolvedValue(menuItems);
    mocks.setPaymentMenuItemAvailability.mockImplementation(async (_qr, id, isAvailable) => ({
      id,
      is_available: isAvailable,
    }));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("loads the full menu and updates the manual sold-out status", async () => {
    const notify = renderDialog();

    expect(screen.getByRole("heading", {
      name: "Menu availability - Manually mark items available or sold out. Each change is saved automatically.",
    })).toBeInTheDocument();
    expect(await screen.findByText("Curry")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Set Curry Sold Out" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("switch", { name: "Set Green tea Available" })).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByRole("switch", { name: "Set Curry Sold Out" }));

    await waitFor(() => {
      expect(mocks.setPaymentMenuItemAvailability).toHaveBeenCalledWith("payment-session", 1, false);
    });
    expect(notify).toHaveBeenCalledWith("success", "Curry marked Sold Out.");
    expect(screen.getByRole("switch", { name: "Set Curry Available" })).toHaveAttribute("aria-checked", "true");
  });

  it("filters items by category and search text", async () => {
    renderDialog();
    expect(await screen.findByText("Curry")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Drinks" }));
    expect(screen.queryByText("Curry")).not.toBeInTheDocument();
    expect(screen.getByText("Green tea")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "All Categories" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Search items or categories..." }), {
      target: { value: "green" },
    });
    expect(screen.queryByText("Curry")).not.toBeInTheDocument();
    expect(screen.getByText("Green tea")).toBeInTheDocument();
  });

  it("keeps availability unchanged and reports a failed save", async () => {
    const notify = renderDialog();
    mocks.setPaymentMenuItemAvailability.mockRejectedValueOnce(new Error("network unavailable"));

    expect(await screen.findByText("Curry")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Set Curry Sold Out" }));

    await waitFor(() => {
      expect(notify).toHaveBeenCalledWith(
        "error",
        "Could not update availability: network unavailable",
      );
    });
    expect(screen.getByRole("switch", { name: "Set Curry Sold Out" })).toHaveAttribute("aria-checked", "false");
  });
});
