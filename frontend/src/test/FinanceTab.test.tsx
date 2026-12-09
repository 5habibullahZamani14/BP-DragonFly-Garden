import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FinanceTab } from "@/components/garden/management/FinanceTab";
import {
  createFinanceObligation,
  fetchFinanceData,
  payFinanceObligation,
  updateFinanceObligation,
} from "@/lib/api";
import { formatMYR } from "@/lib/currency";
import { useWebSocket, type WSEventType } from "@/lib/useWebSocket";

const mocks = vi.hoisted(() => ({
  fetchFinanceData: vi.fn(),
  createFinanceExpense: vi.fn(),
  deleteFinanceExpense: vi.fn(),
  createFinanceObligation: vi.fn(),
  updateFinanceObligation: vi.fn(),
  payFinanceObligation: vi.fn(),
  fetchFinanceObligationReminders: vi.fn(),
  useWebSocket: vi.fn(),
  onEvent: null as ((event: { type: WSEventType; payload: unknown }) => void) | null,
}));

vi.mock("@/lib/api", () => ({
  fetchFinanceData: mocks.fetchFinanceData,
  createFinanceExpense: mocks.createFinanceExpense,
  deleteFinanceExpense: mocks.deleteFinanceExpense,
  createFinanceObligation: mocks.createFinanceObligation,
  updateFinanceObligation: mocks.updateFinanceObligation,
  payFinanceObligation: mocks.payFinanceObligation,
  fetchFinanceObligationReminders: mocks.fetchFinanceObligationReminders,
}));

vi.mock("@/lib/useWebSocket", () => ({
  useWebSocket: mocks.useWebSocket,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const financeData = {
  orders: [],
  items: [],
  order_items: [],
  feedbacks: [],
  help_stats: [],
  inventory_forecast: [],
  recipe_ingredients: [],
  help_requests: [],
  expenses: [],
  obligations: [],
};

describe("FinanceTab live refresh", () => {
  beforeEach(() => {
    vi.mocked(fetchFinanceData).mockReset();
    vi.mocked(createFinanceObligation).mockReset();
    vi.mocked(updateFinanceObligation).mockReset();
    vi.mocked(payFinanceObligation).mockReset();
    vi.mocked(useWebSocket).mockImplementation((_eventTypes, callback) => {
      mocks.onEvent = callback;
      return false;
    });
    vi.mocked(fetchFinanceData).mockResolvedValue(financeData);
  });

  it("refreshes on payment and reconnect events without restoring the initial loading state", async () => {
    render(<FinanceTab />);
    await waitFor(() => expect(fetchFinanceData).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText("m.calculatingFinance")).not.toBeInTheDocument());

    vi.mocked(fetchFinanceData).mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve(financeData), 0))
    );
    await act(async () => {
      mocks.onEvent?.({ type: "NEW_PAYMENT", payload: {} });
    });
    await waitFor(() => expect(fetchFinanceData).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("m.calculatingFinance")).not.toBeInTheDocument();

    await act(async () => {
      mocks.onEvent?.({ type: "CONNECTION_RESTORED", payload: {} });
    });
    await waitFor(() => expect(fetchFinanceData).toHaveBeenCalledTimes(3));

    await act(async () => {
      mocks.onEvent?.({ type: "DATA_REFRESH", payload: {} });
    });
    await waitFor(() => expect(fetchFinanceData).toHaveBeenCalledTimes(4));
  });

  it("shows a calendar-month revenue, estimated cost, gross profit, expenses, and operating estimate", async () => {
    const financeDate = new Date().toISOString();
    vi.mocked(fetchFinanceData).mockResolvedValue({
      ...financeData,
      items: [{ id: 1, name: "Dish", price: 20, total_sold: 2, unit_cost: 5, profit_margin: 75 }],
      order_items: [{
        order_id: 1,
        menu_item_id: 1,
        quantity: 2,
        price_at_order_time: 20,
        type: "food",
        created_at: financeDate,
      }],
      expenses: [{
        id: 1,
        expense_date: financeDate.slice(0, 10),
        category: "utilities",
        description: "Electricity",
        amount_cents: 500,
        amount: 5,
        obligation_payment_id: null,
        created_at: financeDate,
      }],
    });

    render(<FinanceTab />);

    await screen.findByText("m.finance.monthlySummary");
    const monthlySummary = screen.getByText("m.finance.monthlySummary").closest("section");
    expect(monthlySummary).not.toBeNull();
    if (!monthlySummary) return;
    const expectMetric = (label: string, value: string) => {
      const card = within(monthlySummary).getByText(label).closest("div.rounded-2xl");
      expect(card).not.toBeNull();
      if (card) expect(within(card).getByText(value)).toBeInTheDocument();
    };
    expectMetric("m.finance.monthlyRevenue", "RM 40.00");
    expectMetric("m.finance.monthlyCost", "RM 10.00");
    expectMetric("m.finance.monthlyGrossProfit", "RM 30.00");
    expectMetric("m.finance.monthlyExpenses", "RM 5.00");
    expectMetric("m.finance.monthlyOperatingEstimate", "RM 25.00");
  });

  it("compares food, drink, and merchandise revenue with labeled dates and ringgit axes", async () => {
    const saleDate = new Date().toISOString();
    vi.mocked(fetchFinanceData).mockResolvedValue({
      ...financeData,
      order_items: [
        { order_id: 1, menu_item_id: 1, quantity: 1, price_at_order_time: 12, type: "food", created_at: saleDate },
        { order_id: 1, menu_item_id: 2, quantity: 1, price_at_order_time: 7, type: "drink", created_at: saleDate },
        { order_id: 1, menu_item_id: 3, quantity: 1, price_at_order_time: 4, type: "merchandise", created_at: saleDate },
      ],
    });

    render(<FinanceTab />);
    const chart = await screen.findByLabelText("m.finance.chartDescription");
    const chartContent = within(chart);
    expect(chartContent.getByText("m.finance.chartAxisDate")).toBeInTheDocument();
    expect(chartContent.getByText("m.finance.chartAxisRevenue")).toBeInTheDocument();
    expect(chartContent.getByText("m.food")).toBeInTheDocument();
    expect(chartContent.getByText("m.drink")).toBeInTheDocument();
    expect(chartContent.getByText("m.merchandise")).toBeInTheDocument();
  });

  it("formats monetary values in Malaysian ringgit", () => {
    expect(formatMYR(1234.5)).toBe("RM 1,234.50");
    expect(formatMYR(-3.2)).toBe("RM -3.20");
  });

  it("projects enabled unpaid obligations and keeps disabled reminders subdued", async () => {
    const now = new Date();
    const dueDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-25`;
    const arrearsStart = new Date(now.getFullYear(), now.getMonth() - 2, 1);
    const arrearsDueDate = `${arrearsStart.getFullYear()}-${String(arrearsStart.getMonth() + 1).padStart(2, "0")}-01`;
    vi.mocked(fetchFinanceData).mockResolvedValue({
      ...financeData,
      items: [{ id: 1, name: "Dish", price: 20, total_sold: 2, unit_cost: 5, profit_margin: 75 }],
      order_items: [{
        order_id: 1,
        menu_item_id: 1,
        quantity: 2,
        price_at_order_time: 20,
        type: "food",
        created_at: now.toISOString(),
      }],
      expenses: [{
        id: 1,
        expense_date: now.toISOString().slice(0, 10),
        category: "utilities",
        description: "Water",
        amount_cents: 500,
        amount: 5,
        obligation_payment_id: null,
        created_at: now.toISOString(),
      }],
      obligations: [
        {
          id: 10,
          name: "Rent",
          category: "rent",
          amount_cents: 9500,
          amount_is_estimate: false,
          due_date: dueDate,
          due_day: 25,
          cadence: "monthly",
          reminder_days_before: 7,
          enabled: true,
          reminders_enabled: false,
          forecast_enabled: true,
          notes: null,
          completed_at: null,
          created_at: now.toISOString(),
          updated_at: now.toISOString(),
          last_paid_date: null,
          last_paid_amount_cents: null,
        },
        {
          id: 12,
          name: "Monthly payroll",
          category: "payroll",
          amount_cents: 4000,
          amount_is_estimate: true,
          due_date: arrearsDueDate,
          due_day: 1,
          cadence: "monthly",
          reminder_days_before: 5,
          enabled: true,
          reminders_enabled: false,
          forecast_enabled: true,
          notes: null,
          completed_at: null,
          created_at: now.toISOString(),
          updated_at: now.toISOString(),
          last_paid_date: null,
          last_paid_amount_cents: null,
        },
        {
          id: 11,
          name: "Old bill",
          category: "gas",
          amount_cents: 3000,
          amount_is_estimate: true,
          due_date: dueDate,
          due_day: 25,
          cadence: "monthly",
          reminder_days_before: 7,
          enabled: false,
          reminders_enabled: false,
          forecast_enabled: true,
          notes: null,
          completed_at: null,
          created_at: now.toISOString(),
          updated_at: now.toISOString(),
          last_paid_date: null,
          last_paid_amount_cents: null,
        },
      ],
    });

    render(<FinanceTab />);
    const obligationsSection = await screen.findByText("m.finance.obligationsTitle");
    const section = obligationsSection.closest("section");
    expect(section).not.toBeNull();
    if (!section) return;
    const expectProjection = (label: string, value: string) => {
      const metric = within(section).getByText(label).closest("div.rounded-2xl");
      expect(metric).not.toBeNull();
      if (metric) expect(within(metric).getByText(value)).toBeInTheDocument();
    };
    expectProjection("m.finance.expectedObligations", "RM 215.00");
    expectProjection("m.finance.projectedExpenses", "RM 220.00");
    expectProjection("m.finance.projectedOperatingResult", "RM -190.00");

    const disabledDetails = within(section).getByText(/m.finance.inactiveAndCompleted/).closest("details");
    expect(disabledDetails).not.toHaveAttribute("open");
    expect(disabledDetails).not.toBeNull();
    if (disabledDetails) expect(within(disabledDetails).getByText("Old bill")).toBeInTheDocument();
    const forecastToggle = within(section).getByRole("switch", {
      name: "m.finance.includeInForecast Rent",
    });
    fireEvent.click(forecastToggle);
    await waitFor(() => expect(updateFinanceObligation).toHaveBeenCalledWith(10, { forecast_enabled: false }));
  });
});
