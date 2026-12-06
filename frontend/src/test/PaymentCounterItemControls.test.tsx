import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaymentCounterView } from "@/components/garden/PaymentCounterView";
import type { PaymentOrder } from "@/lib/api";

const apiMocks = vi.hoisted(() => ({
  getPaymentCounterSession: vi.fn(),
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
    const t = (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key;
    return () => ({ t });
  })(),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/api")>(),
  getPaymentCounterSession: apiMocks.getPaymentCounterSession,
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

vi.mock("@/components/garden/HelpModal", () => ({ HelpModal: () => null }));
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

    const increaseButton = await screen.findByRole("button", { name: "Increase Kopi O quantity" });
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
});
