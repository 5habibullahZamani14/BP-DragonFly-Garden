import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaymentCounterView } from "@/components/garden/PaymentCounterView";
import type { PaymentOrder } from "@/lib/api";

const apiMocks = vi.hoisted(() => ({
  getPaymentCounterSession: vi.fn(),
  logoutPaymentCounter: vi.fn(),
  fetchUnpaidOrders: vi.fn(),
  fetchPaidOrders: vi.fn(),
  fetchPaymentMethods: vi.fn(),
  fetchMenuItems: vi.fn(),
  fetchPublicSettings: vi.fn(),
  fetchStaffAssistanceRequests: vi.fn(),
  updateOrderItemQuantity: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: (() => {
    const t = (key: string, options?: { defaultValue?: string }) =>
      key === "payment.workingTime" ? "Working time" : options?.defaultValue ?? key;
    return () => ({ t });
  })(),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/api")>(),
  getPaymentCounterSession: apiMocks.getPaymentCounterSession,
  logoutPaymentCounter: apiMocks.logoutPaymentCounter,
  fetchUnpaidOrders: apiMocks.fetchUnpaidOrders,
  fetchPaidOrders: apiMocks.fetchPaidOrders,
  fetchPaymentMethods: apiMocks.fetchPaymentMethods,
  fetchMenuItems: apiMocks.fetchMenuItems,
  fetchPublicSettings: apiMocks.fetchPublicSettings,
  fetchStaffAssistanceRequests: apiMocks.fetchStaffAssistanceRequests,
  updateOrderItemQuantity: apiMocks.updateOrderItemQuantity,
}));

vi.mock("@/lib/useWebSocket", () => ({
  useWebSocket: vi.fn(),
}));

vi.mock("@/components/garden/HelpModal", () => ({
  HelpModal: () => null,
  createHelpSection: (_t: unknown, id: string) => ({ id, title: id, content: null }),
}));
vi.mock("@/components/garden/SettingsModal", () => ({ SettingsModal: () => null }));
vi.mock("@/components/garden/PosOrderModal", () => ({ PosOrderModal: () => null }));
vi.mock("@/components/garden/LargeOrderApprovalPanel", () => ({ LargeOrderApprovalPanel: () => null }));
vi.mock("@/components/garden/MenuAvailabilityDialog", () => ({ MenuAvailabilityDialog: () => null }));

const order: PaymentOrder = {
  id: 17,
  status: "ready",
  table_number: "R4M",
  table_id: 1,
  total_price: 10,
  vat_rate: 0,
  service_charge_rate: 0,
  payment_status: "unpaid",
  total_with_vat: 10,
  service_charge_amount: 0,
  vat_amount: 0,
  rounding_amount: 0,
  total_paid: 0,
  remaining: 10,
  created_at: "2026-12-05T05:00:00.000Z",
  items: [{
    id: 29,
    item_name: "Kopi O",
    quantity: 2,
    price_at_order_time: 5,
    item_status: "ready",
  }],
};

const notify = vi.fn();

describe("PaymentCounterView item controls", () => {
  beforeEach(() => {
    localStorage.clear();
    notify.mockClear();
    apiMocks.getPaymentCounterSession.mockResolvedValue({
      success: true,
      employee: { id: "cashier-1", name: "Cashier" },
    });
    apiMocks.logoutPaymentCounter.mockResolvedValue({ success: true });
    apiMocks.fetchUnpaidOrders.mockResolvedValue([order]);
    apiMocks.fetchPaidOrders.mockResolvedValue([]);
    apiMocks.fetchPaymentMethods.mockResolvedValue([]);
    apiMocks.fetchMenuItems.mockResolvedValue([]);
    apiMocks.fetchPublicSettings.mockResolvedValue(null);
    apiMocks.fetchStaffAssistanceRequests.mockResolvedValue([]);
    apiMocks.updateOrderItemQuantity.mockImplementation(async (_qr, _orderId, _itemId, quantity) => ({
      ...order,
      items: [{ ...order.items[0], quantity }],
    }));
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("adds one to the existing order-item quantity from the plus button", async () => {
    render(<PaymentCounterView qrCode="test-qr" notify={notify} />);

    await screen.findByText("2x Kopi O", {}, { timeout: 5000 });
    const increaseButton = screen.getByRole("button", { name: "Increase Kopi O quantity" });
    fireEvent.click(increaseButton);

    await waitFor(() => {
      expect(apiMocks.updateOrderItemQuantity).toHaveBeenCalledWith(
        "test-qr",
        order.id,
        order.items[0].id,
        3,
        { employee_id: "cashier-1", employee_name: "Cashier" },
      );
    });
  });

  it("does not show a working-time badge while the employee is signed in", async () => {
    apiMocks.fetchPublicSettings.mockResolvedValue({
      work_hours: {
        open_days: [0, 1, 2, 3, 4, 5, 6],
        start: "00:00",
        end: "23:59",
      },
    });

    render(<PaymentCounterView qrCode="test-qr" notify={notify} />);

    await screen.findByText("Cashier");
    await waitFor(() => {
      expect(apiMocks.fetchPublicSettings).toHaveBeenCalled();
      expect(screen.queryByText("payment.outsideWorking")).not.toBeInTheDocument();
    });
    expect(screen.queryByText("Working time")).not.toBeInTheDocument();
  });

  it("requires confirmation before logging out the payment counter", async () => {
    render(<PaymentCounterView qrCode="test-qr" notify={notify} />);

    await screen.findByText("Cashier");
    fireEvent.click(screen.getByRole("button", { name: "payment.logout" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("payment.logoutConfirmDescription");
    expect(apiMocks.logoutPaymentCounter).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "payment.logout" }));
    await waitFor(() => expect(apiMocks.logoutPaymentCounter).toHaveBeenCalledOnce());
  });

  it("uses the shared feedback stars and lets employees clear an optional rating", async () => {
    render(<PaymentCounterView qrCode="test-qr" notify={notify} />);

    await screen.findByText("Cashier");
    fireEvent.click(screen.getByTitle("payment.sendGeneralFeedback"));

    const fiveStarRating = await screen.findByRole("button", { name: "Rate 5 stars" });
    expect(fiveStarRating).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(fiveStarRating);
    expect(fiveStarRating).toHaveAttribute("aria-pressed", "false");
  });
});
