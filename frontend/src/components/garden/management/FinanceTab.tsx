import { useTranslation } from "react-i18next";
import { useState, useEffect, useMemo, useCallback, useRef, type FormEvent } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import {
  createFinanceExpense,
  createFinanceObligation,
  deleteFinanceExpense,
  fetchFinanceData,
  FinanceData,
  FinanceObligation,
  FinanceObligationPayload,
  payFinanceObligation,
  updateFinanceObligation,
} from "@/lib/api";
import { useWebSocket } from "@/lib/useWebSocket";
import { 
  DollarSign, TrendingUp, TrendingDown, PieChart, 
  Activity, ArrowUpRight, ArrowDownRight, PackageOpen,
  Bell, AlertTriangle, Utensils, Brain
} from "lucide-react";
import {
  XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip,
  BarChart, Bar, Cell, LineChart, Line, Legend
} from "recharts";
import ChartCardFooter from "@/components/ui/ChartCardFooter";
import ChartHeaderExport from "@/components/ui/ChartHeaderExport";
import ChartEmptyState from "@/components/ui/ChartEmptyState";
import CardFilters from "@/components/ui/CardFilters";
import { PageSkeleton, ChartSkeleton, KpiSkeleton } from "@/components/ui/LoadingSkeletons";
import { getLocalDateString, matchesTimeframe, parseDbTimestamp, type TimeframeValue } from "@/lib/parseDbTimestamp";
import { safeConsoleError } from "@/lib/safeConsole";
import { formatMYR } from "@/lib/currency";

type ObligationFormState = Omit<FinanceObligationPayload, "amount"> & { amount: string };

const createEmptyObligationForm = (): ObligationFormState => ({
  name: "",
  category: "rent",
  amount: "",
  amount_is_estimate: true,
  due_date: getLocalDateString(new Date()),
  cadence: "monthly",
  reminder_days_before: 7,
  enabled: true,
  reminders_enabled: true,
  forecast_enabled: true,
  notes: "",
});

const countObligationOccurrencesThrough = (obligation: FinanceObligation, cutoffDate: string) => {
  if (obligation.due_date > cutoffDate) return 0;
  if (obligation.cadence === "once") return 1;
  const monthSteps = { monthly: 1, quarterly: 3, yearly: 12 }[obligation.cadence];
  if (!monthSteps) return 0;
  const [startYear, startMonth] = obligation.due_date.split("-").map(Number);
  const [cutoffYear, cutoffMonth] = cutoffDate.split("-").map(Number);
  const cutoffMonthIndex = cutoffYear * 12 + cutoffMonth - 1;
  let monthIndex = startYear * 12 + startMonth - 1;
  let occurrences = 0;
  while (monthIndex <= cutoffMonthIndex) {
    const year = Math.floor(monthIndex / 12);
    const month = monthIndex % 12 + 1;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const day = Math.min(obligation.due_day, lastDay);
    const scheduledDate = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    if (scheduledDate >= obligation.due_date && scheduledDate <= cutoffDate) occurrences += 1;
    monthIndex += monthSteps;
  }
  return occurrences;
};

export const FinanceTab = () => {
  const { t } = useTranslation();
  const [data, setData] = useState<FinanceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [topItemsCount, setTopItemsCount] = useState<number>(5);
  const hasLoadedFinanceDataRef = useRef(false);
  const [expenseDate, setExpenseDate] = useState(() => getLocalDateString(new Date()));
  const [expenseCategory, setExpenseCategory] = useState("ingredients");
  const [expenseDescription, setExpenseDescription] = useState("");
  const [expenseAmount, setExpenseAmount] = useState("");
  const [expenseError, setExpenseError] = useState("");
  const [expenseSaving, setExpenseSaving] = useState(false);
  const [deletingExpenseId, setDeletingExpenseId] = useState<number | null>(null);
  const [obligationForm, setObligationForm] = useState<ObligationFormState>(createEmptyObligationForm);
  const [editingObligationId, setEditingObligationId] = useState<number | null>(null);
  const [obligationSaving, setObligationSaving] = useState(false);
  const [obligationUpdatingId, setObligationUpdatingId] = useState<number | null>(null);
  const [obligationError, setObligationError] = useState("");
  const [payingObligationId, setPayingObligationId] = useState<number | null>(null);
  const [paidAmount, setPaidAmount] = useState("");

  // --- Filter States for Card 1: Overview Metrics ---
  const [metricsTimeframe, setMetricsTimeframe] = useState<TimeframeValue>('all');
  const [metricsStartDate, setMetricsStartDate] = useState<string>("");
  const [metricsEndDate, setMetricsEndDate] = useState<string>("");
  const [metricsProductType, setMetricsProductType] = useState<'all' | 'food' | 'drink' | 'merchandise'>('all');

  // --- Filter States for Card 2: Revenue Timeline Chart ---
  const [timelineTimeframe, setTimelineTimeframe] = useState<TimeframeValue>('all');
  const [timelineStartDate, setTimelineStartDate] = useState<string>("");
  const [timelineEndDate, setTimelineEndDate] = useState<string>("");

  // --- Filter States for Card 3: Top Profit Drivers ---
  const [driversTimeframe, setDriversTimeframe] = useState<TimeframeValue>('all');
  const [driversStartDate, setDriversStartDate] = useState<string>("");
  const [driversEndDate, setDriversEndDate] = useState<string>("");
  const [driversProductType, setDriversProductType] = useState<'all' | 'food' | 'drink' | 'merchandise'>('all');

  // --- Filter States for Card 4: Customer Satisfaction ---
  const [feedbackTimeframe, setFeedbackTimeframe] = useState<TimeframeValue>('all');
  const [feedbackStartDate, setFeedbackStartDate] = useState<string>("");
  const [feedbackEndDate, setFeedbackEndDate] = useState<string>("");
  const [feedbackProductType, setFeedbackProductType] = useState<'all' | 'food' | 'drink' | 'merchandise'>('all');

  // --- Filter States for Card 5: Floor Assistance ---
  const [assistanceTimeframe, setAssistanceTimeframe] = useState<TimeframeValue>('all');
  const [assistanceStartDate, setAssistanceStartDate] = useState<string>("");
  const [assistanceEndDate, setAssistanceEndDate] = useState<string>("");
  const [assistanceProductType, setAssistanceProductType] = useState<'all' | 'food' | 'drink' | 'merchandise'>('all');

  // --- Filter States for Card 6: Order Type Popularity ---
  const [popularityTimeframe, setPopularityTimeframe] = useState<TimeframeValue>('all');
  const [popularityStartDate, setPopularityStartDate] = useState<string>("");
  const [popularityEndDate, setPopularityEndDate] = useState<string>("");
  const [popularityProductType, setPopularityProductType] = useState<'all' | 'food' | 'drink' | 'merchandise'>('all');

  // --- Filter States for Card 7: Stock Depletion Forecast ---
  const [stockTimeframe, setStockTimeframe] = useState<TimeframeValue>('all');
  const [stockStartDate, setStockStartDate] = useState<string>("");
  const [stockEndDate, setStockEndDate] = useState<string>("");
  const [stockProductType, setStockProductType] = useState<'all' | 'food' | 'drink' | 'merchandise'>('all');

  const loadData = useCallback(async () => {
    if (!hasLoadedFinanceDataRef.current) setLoading(true);
    try {
      const res = await fetchFinanceData();
      setData(res);
      hasLoadedFinanceDataRef.current = true;
    } catch (err) {
      safeConsoleError("Failed to load finance data", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useWebSocket([
    "NEW_ORDER",
    "ORDER_STATUS_UPDATE",
    "NEW_PAYMENT",
    "FINANCE_UPDATE",
    "INVENTORY_UPDATE",
    "NEW_FEEDBACK",
    "FEEDBACK_RESPONSE",
    "CALL_WAITER",
    "CALL_WAITER_ACK",
    "MENU_UPDATE",
    "DATA_REFRESH",
    "CONNECTION_RESTORED",
  ], (event) => {
    if (event.type === "MENU_UPDATE") {
      const payload = event.payload as { reason?: string };
      if (payload?.reason === "inventory" || payload?.reason === "order_inventory") return;
    }
    void loadData();
  });

  const filterOrderItems = (
    timeframeVal: TimeframeValue,
    productTypeVal: string,
    startDateVal: string,
    endDateVal: string
  ) => {
    if (!data) return [];
    let items = data.order_items || [];

    if (productTypeVal !== 'all') {
      items = items.filter(item => item.type === productTypeVal);
    }

    if (timeframeVal !== 'all') {
      items = items.filter(item =>
        matchesTimeframe(item.created_at, timeframeVal, startDateVal, endDateVal)
      );
    }

    return items;
  };

  // --- Compute 1. Financial Overview Metrics ---
  const metrics = useMemo(() => {
    if (!data) return { revenue: 0, cost: 0, profit: 0, margin: 0 };
    
    const filtered = filterOrderItems(metricsTimeframe, metricsProductType, metricsStartDate, metricsEndDate);
    
    let revenue = 0;
    let cost = 0;

    const costMap = new Map<number, number>();
    data.items.forEach(item => {
      costMap.set(item.id, item.unit_cost || 0);
    });

    filtered.forEach(oi => {
      const itemRev = oi.quantity * oi.price_at_order_time;
      const unitCost = costMap.get(oi.menu_item_id) || 0;
      const itemCost = oi.quantity * unitCost;

      revenue += itemRev;
      cost += itemCost;
    });

    const profit = revenue - cost;
    const margin = revenue > 0 ? (profit / revenue) * 100 : 0;

    return { revenue, cost, profit, margin };
  }, [data, metricsTimeframe, metricsProductType, metricsStartDate, metricsEndDate]);

  const currentMonthFinance = useMemo(() => {
    if (!data) return {
      revenue: 0,
      cost: 0,
      grossProfit: 0,
      expenses: 0,
      expectedObligations: [],
      expectedObligationTotal: 0,
      projectedExpenses: 0,
      operatingEstimate: 0,
      expenseRows: [],
    };
    const now = new Date();
    const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const monthEnd = getLocalDateString(new Date(now.getFullYear(), now.getMonth() + 1, 0));
    const costMap = new Map<number, number>();
    data.items.forEach((item) => costMap.set(item.id, item.unit_cost || 0));
    const monthItems = data.order_items.filter((item) => {
      const date = parseDbTimestamp(item.created_at);
      return date && date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth();
    });
    const revenue = monthItems.reduce((sum, item) => sum + item.quantity * item.price_at_order_time, 0);
    const cost = monthItems.reduce(
      (sum, item) => sum + item.quantity * (costMap.get(item.menu_item_id) || 0),
      0,
    );
    const expenseRows = (data.expenses || []).filter((expense) => expense.expense_date.startsWith(monthKey));
    const expenses = expenseRows.reduce((sum, expense) => sum + expense.amount_cents / 100, 0);
    const grossProfit = revenue - cost;
    const expectedObligations = (data.obligations || []).filter((obligation) =>
      obligation.enabled
      && obligation.forecast_enabled
      && !obligation.completed_at
      && obligation.due_date <= monthEnd
    );
    const expectedObligationTotal = expectedObligations.reduce(
      (sum, obligation) => sum + obligation.amount_cents / 100 * countObligationOccurrencesThrough(obligation, monthEnd),
      0,
    );
    const projectedExpenses = expenses + expectedObligationTotal;
    return {
      revenue,
      cost,
      grossProfit,
      expenses,
      expectedObligations,
      expectedObligationTotal,
      projectedExpenses,
      operatingEstimate: grossProfit - projectedExpenses,
      expenseRows,
    };
  }, [data]);

  const expenseCategories = [
    "ingredients", "utilities", "electricity", "water", "gas", "rent", "payroll",
    "licenses", "insurance", "maintenance", "supplies", "marketing", "taxes", "loan", "other",
  ] as const;

  const obligationCategories = expenseCategories;
  const activeObligations = (data?.obligations || []).filter((obligation) => obligation.enabled && !obligation.completed_at);
  const disabledObligations = (data?.obligations || []).filter((obligation) => !obligation.enabled && !obligation.completed_at);
  const completedObligations = (data?.obligations || []).filter((obligation) => Boolean(obligation.completed_at));

  const dueSoonObligations = useMemo(() => {
    const today = getLocalDateString(new Date());
    return (data?.obligations || []).filter((obligation) => {
      if (!obligation.enabled || !obligation.reminders_enabled || obligation.completed_at) return false;
      const reminderThrough = new Date(`${today}T00:00:00`);
      reminderThrough.setDate(reminderThrough.getDate() + obligation.reminder_days_before);
      return obligation.due_date <= getLocalDateString(reminderThrough);
    });
  }, [data]);

  const handleExpenseSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setExpenseError("");
    setExpenseSaving(true);
    try {
      await createFinanceExpense({
        expense_date: expenseDate,
        category: expenseCategory,
        description: expenseDescription,
        amount: Number(expenseAmount),
      });
      setExpenseDescription("");
      setExpenseAmount("");
      await loadData();
    } catch (error) {
      safeConsoleError("Failed to record finance expense", error);
      setExpenseError(error instanceof Error ? error.message : t("m.finance.expenseSaveFailed"));
    } finally {
      setExpenseSaving(false);
    }
  };

  const handleExpenseDelete = async (id: number) => {
    const expense = currentMonthFinance.expenseRows.find((candidate) => candidate.id === id);
    const confirmationKey = expense?.obligation_payment_id
      ? "m.finance.obligationPaymentUndoConfirm"
      : "m.finance.expenseDeleteConfirm";
    if (!window.confirm(t(confirmationKey))) return;
    setExpenseError("");
    setDeletingExpenseId(id);
    try {
      await deleteFinanceExpense(id);
      await loadData();
    } catch (error) {
      safeConsoleError("Failed to remove finance expense", error);
      setExpenseError(error instanceof Error ? error.message : t("m.finance.expenseDeleteFailed"));
    } finally {
      setDeletingExpenseId(null);
    }
  };

  const handleObligationSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setObligationError("");
    setObligationSaving(true);
    const payload: FinanceObligationPayload = { ...obligationForm, amount: Number(obligationForm.amount) };
    try {
      if (editingObligationId !== null) {
        await updateFinanceObligation(editingObligationId, payload);
      } else {
        await createFinanceObligation(payload);
      }
      setObligationForm(createEmptyObligationForm());
      setEditingObligationId(null);
      await loadData();
    } catch (error) {
      safeConsoleError("Failed to save finance obligation", error);
      setObligationError(error instanceof Error ? error.message : t("m.finance.obligationSaveFailed"));
    } finally {
      setObligationSaving(false);
    }
  };

  const handleObligationUpdate = async (id: number, patch: Partial<FinanceObligationPayload>) => {
    setObligationError("");
    setObligationUpdatingId(id);
    try {
      await updateFinanceObligation(id, patch);
      await loadData();
    } catch (error) {
      safeConsoleError("Failed to update finance obligation", error);
      setObligationError(error instanceof Error ? error.message : t("m.finance.obligationSaveFailed"));
    } finally {
      setObligationUpdatingId(null);
    }
  };

  const handleEditObligation = (obligation: FinanceObligation) => {
    setEditingObligationId(obligation.id);
    setObligationForm({
      name: obligation.name,
      category: obligation.category,
      amount: (obligation.amount_cents / 100).toFixed(2),
      amount_is_estimate: obligation.amount_is_estimate,
      due_date: obligation.due_date,
      cadence: obligation.cadence,
      reminder_days_before: obligation.reminder_days_before,
      enabled: obligation.enabled,
      reminders_enabled: obligation.reminders_enabled,
      forecast_enabled: obligation.forecast_enabled,
      notes: obligation.notes || "",
    });
  };

  const handleObligationPayment = async (obligationId: number) => {
    setObligationError("");
    setObligationUpdatingId(obligationId);
    try {
      await payFinanceObligation(obligationId, Number(paidAmount));
      setPayingObligationId(null);
      setPaidAmount("");
      await loadData();
    } catch (error) {
      safeConsoleError("Failed to record finance obligation payment", error);
      setObligationError(error instanceof Error ? error.message : t("m.finance.obligationPaymentFailed"));
    } finally {
      setObligationUpdatingId(null);
    }
  };

  // --- Compute 2. Revenue Timeline Chart ---
  const revenueByDay = useMemo(() => {
    const filtered = filterOrderItems(timelineTimeframe, "all", timelineStartDate, timelineEndDate);
    const days: Record<string, {
      date: string;
      dateLabel: string;
      food: number;
      drink: number;
      merchandise: number;
      total: number;
      sortKey: number;
    }> = {};
    
    filtered.forEach(oi => {
      const parsed = parseDbTimestamp(oi.created_at);
      if (!parsed) return;
      const date = getLocalDateString(parsed);
      const dateLabel = parsed.toLocaleDateString('en-MY', {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
      const sortKey = parsed.getTime();
      if (!days[date]) {
        days[date] = { date, dateLabel, food: 0, drink: 0, merchandise: 0, total: 0, sortKey };
      }
      const revenue = oi.quantity * oi.price_at_order_time;
      if (oi.type === "food") {
        days[date].food += revenue;
        days[date].total += revenue;
      } else if (oi.type === "drink") {
        days[date].drink += revenue;
        days[date].total += revenue;
      } else if (oi.type === "merchandise") {
        days[date].merchandise += revenue;
        days[date].total += revenue;
      }
    });

    return Object.values(days)
      .sort((a, b) => a.sortKey - b.sortKey)
      .map(({ date, dateLabel, food, drink, merchandise, total }) => ({
        date,
        dateLabel,
        food,
        drink,
        merchandise,
        total,
      }));
  }, [data, timelineTimeframe, timelineStartDate, timelineEndDate]);

  // --- Compute 3. Top Profit Drivers Chart ---
  const topItemsData = useMemo(() => {
    if (!data) return [];
    
    const filtered = filterOrderItems(driversTimeframe, driversProductType, driversStartDate, driversEndDate);
    const salesMap = new Map<number, { sold: number; revenue: number }>();
    
    filtered.forEach(oi => {
      const existing = salesMap.get(oi.menu_item_id) || { sold: 0, revenue: 0 };
      salesMap.set(oi.menu_item_id, {
        sold: existing.sold + oi.quantity,
        revenue: existing.revenue + (oi.quantity * oi.price_at_order_time)
      });
    });

    return data.items
      .filter(item => {
        if (driversProductType !== 'all' && item.type !== driversProductType) return false;
        const sales = salesMap.get(item.id);
        return sales && sales.sold > 0;
      })
      .map(item => {
        const sales = salesMap.get(item.id) || { sold: 0, revenue: 0 };
        const profit = (item.price - (item.unit_cost || 0)) * sales.sold;
        return {
          name: item.name,
          sold: sales.sold,
          revenue: sales.revenue,
          profit: profit
        };
      })
      .sort((a, b) => b.profit - a.profit)
      .slice(0, topItemsCount);
  }, [data, driversTimeframe, driversProductType, driversStartDate, driversEndDate, topItemsCount]);

  // --- Compute 4. Customer Satisfaction Dimensions ---
  const feedbackChartData = useMemo(() => {
    if (!data || !data.feedbacks) return [];
    
    let filteredFeedbacks = data.feedbacks;
    
    // Timeframe Filter
    if (feedbackTimeframe !== 'all') {
      filteredFeedbacks = filteredFeedbacks.filter(fb =>
        matchesTimeframe(fb.created_at, feedbackTimeframe, feedbackStartDate, feedbackEndDate)
      );
    }

    // Product Type Filter
    if (feedbackProductType !== 'all') {
      const matchingOrderIds = new Set<number>();
      data.order_items.forEach(oi => {
        if (oi.type === feedbackProductType) {
          matchingOrderIds.add(oi.order_id);
        }
      });
      filteredFeedbacks = filteredFeedbacks.filter(fb => fb.order_id && matchingOrderIds.has(fb.order_id));
    }

    let staffSum = 0, appSum = 0, cleanSum = 0, foodSum = 0, atmosSum = 0, valSum = 0;
    let staffCount = 0, appCount = 0, cleanCount = 0, foodCount = 0, atmosCount = 0, valCount = 0;

    filteredFeedbacks.forEach(fb => {
      if (fb.rating_staff !== null) { staffSum += fb.rating_staff; staffCount++; }
      if (fb.rating_app !== null) { appSum += fb.rating_app; appCount++; }
      if (fb.rating_cleanliness !== null) { cleanSum += fb.rating_cleanliness; cleanCount++; }
      if (fb.rating_food !== null) { foodSum += fb.rating_food; foodCount++; }
      if (fb.rating_atmosphere !== null) { atmosSum += fb.rating_atmosphere; atmosCount++; }
      if (fb.rating_value !== null) { valSum += fb.rating_value; valCount++; }
    });

    return [
      { name: "Staff", rating: staffCount > 0 ? parseFloat((staffSum / staffCount).toFixed(2)) : 0 },
      { name: "App", rating: appCount > 0 ? parseFloat((appSum / appCount).toFixed(2)) : 0 },
      { name: "Cleanliness", rating: cleanCount > 0 ? parseFloat((cleanSum / cleanCount).toFixed(2)) : 0 },
      { name: "Food Quality", rating: foodCount > 0 ? parseFloat((foodSum / foodCount).toFixed(2)) : 0 },
      { name: "Atmosphere", rating: atmosCount > 0 ? parseFloat((atmosSum / atmosCount).toFixed(2)) : 0 },
      { name: "Value for Money", rating: valCount > 0 ? parseFloat((valSum / valCount).toFixed(2)) : 0 },
    ];
  }, [data, feedbackTimeframe, feedbackProductType, feedbackStartDate, feedbackEndDate]);

  // Actions recommendations based on dimensions averages
  const satisfactionAdvice = useMemo(() => {
    if (feedbackChartData.length === 0) return null;
    
    // Check if there's actual data (ratings > 0)
    const validRatings = feedbackChartData.filter(d => d.rating > 0);
    if (validRatings.length === 0) return null;
    
    const minItem = validRatings.reduce((prev, curr) => prev.rating < curr.rating ? prev : curr);
    
    let action = "";
    if (minItem.name === "Staff") {
      action = "Staff service is crucial. Action: Arrange a customer service training refresher for table floor staff.";
    } else if (minItem.name === "App") {
      action = "Digital ordering speed is affecting guest experience. Action: Ensure hotspot routers and network speed are optimized.";
    } else if (minItem.name === "Cleanliness") {
      action = "Guests notice sanitation details. Action: Set up hourly table and dining area cleanliness sweeps.";
    } else if (minItem.name === "Food Quality") {
      action = "Dishes must meet our high standards consistently. Action: Audit ingredients freshness and run a quality check in the kitchen.";
    } else if (minItem.name === "Atmosphere") {
      action = "The ambiance could be warmer. Action: Lower background music volume slightly and adjust dining room lighting.";
    } else if (minItem.name === "Value for Money") {
      action = "Guests are price sensitive. Action: Introduce promotional discount tags on high-margin dishes to boost perception of value.";
    }
    return `Lowest Rated: ${minItem.name} (${minItem.rating}/5.0). ${action}`;
  }, [feedbackChartData]);

  // --- Compute 5. Floor Assistance Peak Days ---
  const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const helpRequestsData = useMemo(() => {
    if (!data || !data.help_requests) return [];
    
    let filteredHelp = data.help_requests;

    // Timeframe Filter
    if (assistanceTimeframe !== 'all') {
      filteredHelp = filteredHelp.filter(hr =>
        matchesTimeframe(hr.requested_at, assistanceTimeframe, assistanceStartDate, assistanceEndDate)
      );
    }

    // Product Type Filter (Associated with table orders of selected type on same day)
    if (assistanceProductType !== 'all') {
      const validTableDates = new Set<string>();

      const matchingOrderIds = new Set<number>();
      data.order_items.forEach(oi => {
        if (oi.type === assistanceProductType) {
          matchingOrderIds.add(oi.order_id);
        }
      });
      
      data.orders.forEach(o => {
        if (o.table_id && matchingOrderIds.has(o.id)) {
          const parsed = parseDbTimestamp(o.created_at);
          if (parsed) {
            validTableDates.add(`${o.table_id}_${getLocalDateString(parsed)}`);
          }
        }
      });
      
      filteredHelp = filteredHelp.filter(hr => {
        const parsed = parseDbTimestamp(hr.requested_at);
        if (!parsed) return false;
        return validTableDates.has(`${hr.table_id}_${getLocalDateString(parsed)}`);
      });
    }

    const counts: Record<string, number> = {};
    dayNames.forEach(name => { counts[name] = 0; });
    
    filteredHelp.forEach(row => {
      const parsed = parseDbTimestamp(row.requested_at);
      if (!parsed) return;
      const dayIndex = parsed.getDay();
      if (dayIndex >= 0 && dayIndex < 7) {
        counts[dayNames[dayIndex]] += 1;
      }
    });

    return Object.entries(counts).map(([day, count]) => ({ day, count }));
  }, [data, assistanceTimeframe, assistanceProductType, assistanceStartDate, assistanceEndDate]);

  // Peak help call text
  const peakHelpDayText = useMemo(() => {
    if (helpRequestsData.length === 0) return null;
    const maxItem = helpRequestsData.reduce((prev, curr) => prev.count > curr.count ? prev : curr);
    if (maxItem.count === 0) return "No staff assistance requests recorded for the selected filters.";
    return `Peak Floor Traffic: ${maxItem.day} (${maxItem.count} staff calls). Action: Schedule extra floor staff on ${maxItem.day}s to ensure prompt service.`;
  }, [helpRequestsData]);

  // --- Compute 6. Order Type Popularity Timeline ---
  const orderPopularityData = useMemo(() => {
    if (!data) return [];
    
    let filteredOrders = data.orders.filter((order) => !order.parent_order_id);

    // Timeframe Filter
    if (popularityTimeframe !== 'all') {
      filteredOrders = filteredOrders.filter(o =>
        matchesTimeframe(o.created_at, popularityTimeframe, popularityStartDate, popularityEndDate)
      );
    }

    // Product Type Filter (Only count orders containing the selected type)
    if (popularityProductType !== 'all') {
      const matchingOrderIds = new Set<number>();
      const parentOrderById = new Map(data.orders.map((order) => [order.id, order.parent_order_id]));
      data.order_items.forEach(oi => {
        if (oi.type === popularityProductType) {
          matchingOrderIds.add(oi.order_id);
          const parentOrderId = parentOrderById.get(oi.order_id);
          if (parentOrderId) matchingOrderIds.add(parentOrderId);
        }
      });
      filteredOrders = filteredOrders.filter(o => matchingOrderIds.has(o.id));
    }

    const days: Record<string, { date: string; dine_in: number; takeaway: number; delivery: number; pickup: number; counter: number; sortKey: number }> = {};
    
    filteredOrders.forEach(order => {
      const parsed = parseDbTimestamp(order.created_at);
      if (!parsed) return;
      const date = parsed.toLocaleDateString('en-MY', { month: 'short', day: 'numeric' });
      if (!days[date]) {
        days[date] = { date, dine_in: 0, takeaway: 0, delivery: 0, pickup: 0, counter: 0, sortKey: parsed.getTime() };
      }
      
      const type = order.order_type || "DINE_IN";
      if (type === "DINE_IN") days[date].dine_in += 1;
      else if (type === "TAKEAWAY") days[date].takeaway += 1;
      else if (type === "DELIVERY") days[date].delivery += 1;
      else if (type === "PICKUP") days[date].pickup += 1;
      else if (type === "COUNTER") days[date].counter += 1;
    });

    return Object.values(days).sort((a, b) => a.sortKey - b.sortKey);
  }, [data, popularityTimeframe, popularityProductType, popularityStartDate, popularityEndDate]);

  // --- Compute 7. Stock Depletion Forecast ---
  const restockingForecastData = useMemo(() => {
    if (!data || !data.inventory_forecast || !data.recipe_ingredients) return [];

    // Filter order items by selected timeframe
    const filteredStockOrderItems = filterOrderItems(stockTimeframe, "all", stockStartDate, stockEndDate);

    // Calculate timeframe duration in days
    let daysCount = 30; // default baseline
    if (stockTimeframe === 'today' || stockTimeframe === 'yesterday') {
      daysCount = 1;
    } else if (stockTimeframe === 'week') {
      daysCount = 7;
    } else if (stockTimeframe === 'month') {
      daysCount = 30;
    } else if (stockTimeframe === 'custom') {
      if (stockStartDate && stockEndDate) {
        const start = new Date(stockStartDate);
        const end = new Date(stockEndDate);
        const diffTime = Math.abs(end.getTime() - start.getTime());
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
        daysCount = diffDays > 0 ? diffDays : 1;
      }
    } else if (stockTimeframe === 'all') {
      if (data.orders.length > 0) {
        const timestamps = data.orders
          .map(o => parseDbTimestamp(o.created_at)?.getTime())
          .filter((t): t is number => t != null);
        if (timestamps.length > 0) {
          const minTime = Math.min(...timestamps);
          const maxTime = Math.max(...timestamps);
          const diffDays = Math.ceil(Math.abs(maxTime - minTime) / (1000 * 60 * 60 * 24));
          daysCount = diffDays > 0 ? diffDays : 1;
        }
      }
    }

    // Map ingredients usage in this timeframe
    const usageMap = new Map<number, number>();
    filteredStockOrderItems.forEach(oi => {
      const recipe = data.recipe_ingredients.filter(ri => ri.menu_item_id === oi.menu_item_id);
      recipe.forEach(ri => {
        const usedAmount = oi.quantity * ri.quantity_required;
        usageMap.set(ri.inventory_item_id, (usageMap.get(ri.inventory_item_id) || 0) + usedAmount);
      });
    });

    return [...data.inventory_forecast]
      .filter(item => {
        if (stockProductType !== 'all') {
          const types = item.linked_types.split(',');
          return types.includes(stockProductType);
        }
        return true;
      })
      .map(item => {
        const totalUsage = usageMap.get(item.id) || 0;
        const burnRatePerDay = totalUsage / daysCount;
        const daysRemaining = burnRatePerDay > 0 ? (item.current_stock / burnRatePerDay) : null;
        
        let recommendation = "Healthy Stock";
        if (daysRemaining !== null) {
          if (daysRemaining < 3) recommendation = "Restock URGENTLY (within 2 days)";
          else if (daysRemaining < 7) recommendation = "Order replenishment soon";
        }
        return {
          ...item,
          burn_rate_day: burnRatePerDay,
          days_remaining: daysRemaining !== null ? parseFloat(daysRemaining.toFixed(1)) : null,
          recommendation
        };
      })
      .sort((a, b) => {
        if (a.days_remaining === null) return 1;
        if (b.days_remaining === null) return -1;
        return a.days_remaining - b.days_remaining;
      })
      .slice(0, 5);
  }, [data, stockTimeframe, stockProductType, stockStartDate, stockEndDate]);

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64 text-foreground/40 font-medium">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mr-3"></div>
        {t("m.calculatingFinance")}
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in text-slate-800">
      {loading ? (
        <PageSkeleton />
      ) : (
        <>
      {/* Header Section */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-end gap-4 px-2">
        <div>
          <h2 className="text-3xl font-1 font-bold text-[#142d1f]">
            {t("m.finInt")}
          </h2>
          <p className="text-foreground/60 mt-1 font-medium">{t("m.financeDesc")}</p>
        </div>
      </div>

      {/* Overview Metrics Section Filter */}
      <CardFilters
        label={t("m.finance.filterMetrics")}
        timeframe={metricsTimeframe}
        onTimeframeChange={setMetricsTimeframe}
        productType={metricsProductType}
        onProductTypeChange={setMetricsProductType}
        startDate={metricsStartDate}
        onStartDateChange={setMetricsStartDate}
        endDate={metricsEndDate}
        onEndDateChange={setMetricsEndDate}
      />

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="bg-white/80 backdrop-blur border border-white/50 shadow-lg rounded-3xl overflow-hidden relative">
          <div className="absolute top-0 right-0 p-4 opacity-10">
            <DollarSign className="w-16 h-16" />
          </div>
          <CardContent className="p-6 relative z-10">
            <p className="text-sm font-bold tracking-wider uppercase text-foreground/50 mb-1">{t("m.totRev")}</p>
            <h4 className="text-4xl font-1 font-bold text-emerald-700">{formatMYR(metrics.revenue)}</h4>
            <div className="mt-4 flex items-center text-xs font-bold text-emerald-600 bg-emerald-50 w-fit px-2 py-1 rounded-full">
              <ArrowUpRight className="w-3 h-3 mr-1" /> {t("m.grossIncome")}
            </div>
          </CardContent>
        </Card>

        <Card className="bg-white/80 backdrop-blur border border-white/50 shadow-lg rounded-3xl overflow-hidden relative">
          <div className="absolute top-0 right-0 p-4 opacity-10">
            <PackageOpen className="w-16 h-16" />
          </div>
          <CardContent className="p-6 relative z-10">
            <p className="text-sm font-bold tracking-wider uppercase text-foreground/50 mb-1">{t("m.cogs")}</p>
            <h4 className="text-4xl font-1 font-bold text-rose-700">{formatMYR(metrics.cost)}</h4>
            <div className="mt-4 flex items-center text-xs font-bold text-rose-600 bg-rose-50 w-fit px-2 py-1 rounded-full">
              <ArrowDownRight className="w-3 h-3 mr-1" /> {t("m.ingredientCosts")}
            </div>
          </CardContent>
        </Card>

        <Card className="bg-white/80 backdrop-blur border border-white/50 shadow-lg rounded-3xl overflow-hidden relative">
          <div className="absolute top-0 right-0 p-4 opacity-10">
            <TrendingUp className="w-16 h-16" />
          </div>
          <CardContent className="p-6 relative z-10">
            <p className="text-sm font-bold tracking-wider uppercase text-foreground/50 mb-1">{t("m.grossProf")}</p>
            <h4 className="text-4xl font-1 font-bold text-blue-700">{formatMYR(metrics.profit)}</h4>
            <div className="mt-4 flex items-center text-xs font-bold text-blue-600 bg-blue-50 w-fit px-2 py-1 rounded-full">
              <Activity className="w-3 h-3 mr-1" /> {t("m.netEarn")}
            </div>
          </CardContent>
        </Card>

        <Card className="bg-white/80 backdrop-blur border border-white/50 shadow-lg rounded-3xl overflow-hidden relative">
          <div className="absolute top-0 right-0 p-4 opacity-10">
            <PieChart className="w-16 h-16" />
          </div>
          <CardContent className="p-6 relative z-10">
            <p className="text-sm font-bold tracking-wider uppercase text-foreground/50 mb-1">{t("m.averageMargin")}</p>
            <h4 className="text-4xl font-1 font-bold text-violet-700">{metrics.margin.toFixed(1)}%</h4>
            <div className="mt-4 flex items-center text-xs font-bold text-violet-600 bg-violet-50 w-fit px-2 py-1 rounded-full">
              <PieChart className="w-3 h-3 mr-1" /> {t("m.profitability")}
            </div>
          </CardContent>
        </Card>
      </div>

      <section className="space-y-4 rounded-3xl border border-white/50 bg-white/75 p-6 shadow-lg">
        <div>
          <h3 className="font-1 text-xl font-bold text-[#142d1f]">{t("m.finance.monthlySummary")}</h3>
          <p className="mt-1 text-sm text-foreground/60">{t("m.finance.monthlySummaryDescription")}</p>
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {[
            [t("m.finance.monthlyRevenue"), currentMonthFinance.revenue],
            [t("m.finance.monthlyCost"), currentMonthFinance.cost],
            [t("m.finance.monthlyGrossProfit"), currentMonthFinance.grossProfit],
            [t("m.finance.monthlyExpenses"), currentMonthFinance.expenses],
            [t("m.finance.monthlyOperatingEstimate"), currentMonthFinance.operatingEstimate],
          ].map(([label, amount]) => (
            <div key={String(label)} className="rounded-2xl bg-slate-50 p-4">
              <p className="text-xs font-semibold text-slate-500">{label}</p>
              <p className="mt-1 text-lg font-bold text-slate-800">{formatMYR(Number(amount))}</p>
            </div>
          ))}
        </div>
        <p className="text-xs leading-relaxed text-amber-800">{t("m.finance.monthlyEstimateDisclaimer")}</p>

        <form onSubmit={handleExpenseSubmit} className="grid gap-3 border-t border-slate-200 pt-4 md:grid-cols-2 xl:grid-cols-5">
          <label className="text-sm font-semibold text-slate-700">
            {t("m.finance.expenseDate")}
            <input
              aria-label={t("m.finance.expenseDate")}
              type="date"
              required
              value={expenseDate}
              onChange={(event) => setExpenseDate(event.target.value)}
              className="mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-normal"
            />
          </label>
          <label className="text-sm font-semibold text-slate-700">
            {t("m.finance.expenseCategory")}
            <select
              aria-label={t("m.finance.expenseCategory")}
              value={expenseCategory}
              onChange={(event) => setExpenseCategory(event.target.value)}
              className="mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-normal"
            >
              {expenseCategories.map((category) => (
                <option key={category} value={category}>{t(`m.finance.category.${category}`)}</option>
              ))}
            </select>
          </label>
          <label className="text-sm font-semibold text-slate-700">
            {t("m.finance.expenseDescription")}
            <input
              aria-label={t("m.finance.expenseDescription")}
              type="text"
              required
              maxLength={250}
              value={expenseDescription}
              onChange={(event) => setExpenseDescription(event.target.value)}
              className="mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-normal"
            />
          </label>
          <label className="text-sm font-semibold text-slate-700">
            {t("m.finance.expenseAmount")}
            <input
              aria-label={t("m.finance.expenseAmount")}
              type="number"
              min="0.01"
              max="10000000"
              step="0.01"
              required
              value={expenseAmount}
              onChange={(event) => setExpenseAmount(event.target.value)}
              className="mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-normal"
            />
          </label>
          <button
            type="submit"
            disabled={expenseSaving}
            className="self-end rounded-xl bg-emerald-700 px-4 py-2.5 font-bold text-white transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {expenseSaving ? t("m.finance.savingExpense") : t("m.finance.recordExpense")}
          </button>
          {expenseError && <p role="alert" className="text-sm font-medium text-red-700 md:col-span-2 xl:col-span-5">{expenseError}</p>}
        </form>

        <div className="overflow-x-auto">
          <h4 className="mb-2 font-semibold text-slate-700">{t("m.finance.expensesThisMonth")}</h4>
          {currentMonthFinance.expenseRows.length === 0 ? (
            <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">{t("m.finance.noExpenses")}</p>
          ) : (
            <table className="w-full min-w-[600px] text-left text-sm">
              <thead className="border-b text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2">{t("m.finance.expenseDate")}</th>
                  <th className="py-2">{t("m.finance.expenseCategory")}</th>
                  <th className="py-2">{t("m.finance.expenseDescription")}</th>
                  <th className="py-2 text-right">{t("m.finance.expenseAmount")}</th>
                  <th className="py-2 text-right">{t("m.finance.expenseActions")}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {currentMonthFinance.expenseRows.map((expense) => (
                  <tr key={expense.id}>
                    <td className="py-2">{expense.expense_date}</td>
                    <td className="py-2">{t(`m.finance.category.${expense.category}`)}</td>
                    <td className="py-2">{expense.description}</td>
                    <td className="py-2 text-right">{formatMYR(expense.amount_cents / 100)}</td>
                    <td className="py-2 text-right">
                      <button
                        type="button"
                        disabled={deletingExpenseId === expense.id}
                        onClick={() => void handleExpenseDelete(expense.id)}
                        className="rounded-lg px-2 py-1 text-red-700 hover:bg-red-50 disabled:opacity-50"
                        aria-label={`${t(expense.obligation_payment_id ? "m.finance.undoPayment" : "m.finance.deleteExpense")} ${expense.description}`}
                      >
                        {deletingExpenseId === expense.id
                          ? t("m.finance.deletingExpense")
                          : t(expense.obligation_payment_id ? "m.finance.undoPayment" : "m.finance.deleteExpense")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section className="space-y-5 rounded-3xl border border-emerald-100 bg-white/80 p-6 shadow-lg">
        <div>
          <h3 className="font-1 text-xl font-bold text-[#142d1f]">{t("m.finance.obligationsTitle")}</h3>
          <p className="mt-1 text-sm text-foreground/60">{t("m.finance.obligationsDescription")}</p>
        </div>

        {dueSoonObligations.length > 0 && (
          <div role="status" aria-live="polite" className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
            <h4 className="font-semibold text-amber-950">{t("m.finance.dueRemindersTitle")}</h4>
            <ul className="mt-2 space-y-1 text-sm text-amber-900">
              {dueSoonObligations.map((obligation) => (
                <li key={obligation.id}>
                  <strong>{obligation.name}</strong> — {t("m.finance.dueOn", { date: obligation.due_date })} ·
                  {" "}{formatMYR(obligation.amount_cents / 100)}{obligation.amount_is_estimate ? ` (${t("m.finance.estimateLabel")})` : ""}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="grid gap-3 md:grid-cols-3">
          {[
            [t("m.finance.expectedObligations"), currentMonthFinance.expectedObligationTotal],
            [t("m.finance.projectedExpenses"), currentMonthFinance.projectedExpenses],
            [t("m.finance.projectedOperatingResult"), currentMonthFinance.operatingEstimate],
          ].map(([label, amount]) => (
            <div key={String(label)} className="rounded-2xl border border-emerald-100 bg-emerald-50/60 p-4">
              <p className="text-xs font-semibold text-emerald-900/70">{label}</p>
              <p className="mt-1 text-xl font-bold text-emerald-950">{formatMYR(Number(amount))}</p>
            </div>
          ))}
        </div>
        <p className="text-xs leading-relaxed text-slate-600">{t("m.finance.projectionDisclaimer")}</p>

        <form onSubmit={handleObligationSubmit} className="grid gap-3 border-t border-slate-200 pt-5 md:grid-cols-2 xl:grid-cols-4">
          <label className="text-sm font-semibold text-slate-700">
            {t("m.finance.obligationName")}
            <input
              aria-label={t("m.finance.obligationName")}
              type="text"
              maxLength={120}
              required
              value={obligationForm.name}
              onChange={(event) => setObligationForm((form) => ({ ...form, name: event.target.value }))}
              className="mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-normal"
            />
          </label>
          <label className="text-sm font-semibold text-slate-700">
            {t("m.finance.expenseCategory")}
            <select
              aria-label={t("m.finance.expenseCategory")}
              value={obligationForm.category}
              onChange={(event) => setObligationForm((form) => ({ ...form, category: event.target.value }))}
              className="mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-normal"
            >
              {obligationCategories.map((category) => (
                <option key={category} value={category}>{t(`m.finance.category.${category}`)}</option>
              ))}
            </select>
          </label>
          <label className="text-sm font-semibold text-slate-700">
            {t("m.finance.plannedAmount")}
            <input
              aria-label={t("m.finance.plannedAmount")}
              type="number"
              min="0.01"
              max="10000000"
              step="0.01"
              required
              value={obligationForm.amount}
              onChange={(event) => setObligationForm((form) => ({ ...form, amount: event.target.value }))}
              className="mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-normal"
            />
          </label>
          <label className="text-sm font-semibold text-slate-700">
            {t("m.finance.nextDueDate")}
            <input
              aria-label={t("m.finance.nextDueDate")}
              type="date"
              required
              value={obligationForm.due_date}
              onChange={(event) => setObligationForm((form) => ({ ...form, due_date: event.target.value }))}
              className="mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-normal"
            />
          </label>
          <label className="text-sm font-semibold text-slate-700">
            {t("m.finance.schedule")}
            <select
              aria-label={t("m.finance.schedule")}
              value={obligationForm.cadence}
              onChange={(event) => setObligationForm((form) => ({ ...form, cadence: event.target.value as FinanceObligation["cadence"] }))}
              className="mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-normal"
            >
              {(["monthly", "quarterly", "yearly", "once"] as const).map((cadence) => (
                <option key={cadence} value={cadence}>{t(`m.finance.cadence.${cadence}`)}</option>
              ))}
            </select>
          </label>
          <label className="text-sm font-semibold text-slate-700">
            {t("m.finance.remindDaysBefore")}
            <input
              aria-label={t("m.finance.remindDaysBefore")}
              type="number"
              min="0"
              max="60"
              step="1"
              required
              value={obligationForm.reminder_days_before}
              onChange={(event) => setObligationForm((form) => ({ ...form, reminder_days_before: Number(event.target.value) }))}
              className="mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-normal"
            />
          </label>
          <label className="text-sm font-semibold text-slate-700 md:col-span-2">
            {t("m.finance.obligationNotes")}
            <textarea
              aria-label={t("m.finance.obligationNotes")}
              maxLength={500}
              rows={2}
              value={obligationForm.notes || ""}
              onChange={(event) => setObligationForm((form) => ({ ...form, notes: event.target.value }))}
              className="mt-1 block w-full resize-y rounded-xl border border-slate-200 bg-white px-3 py-2 font-normal"
            />
          </label>

          <div className="grid gap-2 rounded-xl bg-slate-50 p-3 md:col-span-2 xl:col-span-4 sm:grid-cols-2">
            <label className="flex items-center justify-between gap-3 text-sm text-slate-700">
              <span>{t("m.finance.amountIsEstimate")}</span>
              <Switch
                checked={obligationForm.amount_is_estimate}
                onCheckedChange={(checked) => setObligationForm((form) => ({ ...form, amount_is_estimate: checked }))}
                aria-label={t("m.finance.amountIsEstimate")}
              />
            </label>
            <label className="flex items-center justify-between gap-3 text-sm text-slate-700">
              <span>{t("m.finance.trackObligation")}</span>
              <Switch
                checked={obligationForm.enabled}
                onCheckedChange={(checked) => setObligationForm((form) => ({ ...form, enabled: checked }))}
                aria-label={t("m.finance.trackObligation")}
              />
            </label>
            <label className="flex items-center justify-between gap-3 text-sm text-slate-700">
              <span>{t("m.finance.enableReminders")}</span>
              <Switch
                checked={obligationForm.reminders_enabled}
                onCheckedChange={(checked) => setObligationForm((form) => ({ ...form, reminders_enabled: checked }))}
                aria-label={t("m.finance.enableReminders")}
              />
            </label>
            <label className="flex items-center justify-between gap-3 text-sm text-slate-700">
              <span>{t("m.finance.includeInForecast")}</span>
              <Switch
                checked={obligationForm.forecast_enabled}
                onCheckedChange={(checked) => setObligationForm((form) => ({ ...form, forecast_enabled: checked }))}
                aria-label={t("m.finance.includeInForecast")}
              />
            </label>
          </div>
          {obligationError && <p role="alert" className="text-sm font-medium text-red-700 md:col-span-2 xl:col-span-4">{obligationError}</p>}
          <div className="flex flex-wrap gap-2 xl:col-span-4">
            <button
              type="submit"
              disabled={obligationSaving}
              className="rounded-xl bg-emerald-700 px-4 py-2.5 font-bold text-white transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {obligationSaving
                ? t("m.finance.savingObligation")
                : editingObligationId === null
                  ? t("m.finance.addObligation")
                  : t("m.finance.saveObligation")}
            </button>
            {editingObligationId !== null && (
              <button
                type="button"
                onClick={() => {
                  setEditingObligationId(null);
                  setObligationForm(createEmptyObligationForm());
                }}
                className="rounded-xl border border-slate-300 px-4 py-2.5 font-semibold text-slate-700 hover:bg-slate-50"
              >
                {t("m.cancel")}
              </button>
            )}
          </div>
        </form>

        {activeObligations.length === 0 ? (
          <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">{t("m.finance.noActiveObligations")}</p>
        ) : (
          <div className="space-y-3">
            {activeObligations.map((obligation) => (
              <article key={obligation.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="font-bold text-slate-900">{obligation.name}</h4>
                      <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800">
                        {t(`m.finance.category.${obligation.category}`)}
                      </span>
                      {obligation.amount_is_estimate && (
                        <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800">{t("m.finance.estimateLabel")}</span>
                      )}
                    </div>
                    <p className="mt-1 text-sm text-slate-600">
                      {formatMYR(obligation.amount_cents / 100)} · {t(`m.finance.cadence.${obligation.cadence}`)} · {t("m.finance.dueOn", { date: obligation.due_date })}
                    </p>
                    {obligation.notes && <p className="mt-2 whitespace-pre-wrap text-sm text-slate-500">{obligation.notes}</p>}
                    {obligation.last_paid_date && (
                      <p className="mt-2 text-xs text-slate-500">
                        {t("m.finance.lastPaid", {
                          date: obligation.last_paid_date,
                          amount: formatMYR((obligation.last_paid_amount_cents || 0) / 100),
                        })}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => handleEditObligation(obligation)}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      {t("m.finance.editObligation")}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPayingObligationId(payingObligationId === obligation.id ? null : obligation.id);
                        setPaidAmount((obligation.amount_cents / 100).toFixed(2));
                        setObligationError("");
                      }}
                      className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
                    >
                      {t("m.finance.recordPayment")}
                    </button>
                  </div>
                </div>

                <div className="mt-4 grid gap-2 border-t border-slate-100 pt-3 sm:grid-cols-3">
                  {([
                    ["enabled", "m.finance.trackObligation"],
                    ["reminders_enabled", "m.finance.enableReminders"],
                    ["forecast_enabled", "m.finance.includeInForecast"],
                  ] as const).map(([field, labelKey]) => (
                    <label key={field} className="flex items-center justify-between gap-3 text-sm text-slate-600">
                      <span>{t(labelKey)}</span>
                      <Switch
                        checked={obligation[field]}
                        disabled={obligationUpdatingId === obligation.id}
                        onCheckedChange={(checked) => void handleObligationUpdate(obligation.id, { [field]: checked })}
                        aria-label={`${t(labelKey)} ${obligation.name}`}
                      />
                    </label>
                  ))}
                </div>

                {payingObligationId === obligation.id && (
                  <form
                    className="mt-4 flex flex-wrap items-end gap-3 rounded-xl bg-emerald-50 p-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void handleObligationPayment(obligation.id);
                    }}
                  >
                    <label className="text-sm font-semibold text-slate-700">
                      {t("m.finance.actualPaymentAmount")}
                      <input
                        aria-label={`${t("m.finance.actualPaymentAmount")} ${obligation.name}`}
                        type="number"
                        min="0.01"
                        max="10000000"
                        step="0.01"
                        required
                        value={paidAmount}
                        onChange={(event) => setPaidAmount(event.target.value)}
                        className="mt-1 block w-48 rounded-xl border border-slate-200 bg-white px-3 py-2 font-normal"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={obligationUpdatingId === obligation.id}
                      className="rounded-xl bg-emerald-700 px-4 py-2.5 font-bold text-white hover:bg-emerald-800 disabled:opacity-60"
                    >
                      {obligationUpdatingId === obligation.id ? t("m.finance.savingExpense") : t("m.finance.confirmPayment")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPayingObligationId(null)}
                      className="rounded-xl border border-slate-300 px-4 py-2.5 font-semibold text-slate-700 hover:bg-white"
                    >
                      {t("m.cancel")}
                    </button>
                  </form>
                )}
              </article>
            ))}
          </div>
        )}

        {(disabledObligations.length > 0 || completedObligations.length > 0) && (
          <details className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 text-slate-600">
            <summary className="cursor-pointer text-sm font-semibold">
              {t("m.finance.inactiveAndCompleted", { count: disabledObligations.length + completedObligations.length })}
            </summary>
            <div className="mt-4 space-y-2">
              {disabledObligations.map((obligation) => (
                <div key={obligation.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white/70 p-3 opacity-70">
                  <div>
                    <p className="font-semibold text-slate-700">{obligation.name}</p>
                    <p className="text-xs">{t(`m.finance.category.${obligation.category}`)} · {formatMYR(obligation.amount_cents / 100)} · {t("m.finance.dueOn", { date: obligation.due_date })}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <button type="button" onClick={() => handleEditObligation(obligation)} className="text-sm font-semibold text-emerald-800 hover:underline">
                      {t("m.finance.editObligation")}
                    </button>
                    <Switch
                      checked={false}
                      disabled={obligationUpdatingId === obligation.id}
                      onCheckedChange={(checked) => void handleObligationUpdate(obligation.id, { enabled: checked })}
                      aria-label={`${t("m.finance.trackObligation")} ${obligation.name}`}
                    />
                  </div>
                </div>
              ))}
              {completedObligations.map((obligation) => (
                <div key={obligation.id} className="rounded-xl bg-white/70 p-3 opacity-60">
                  <p className="font-semibold text-slate-700">{obligation.name} · {t("m.finance.completed")}</p>
                  <p className="text-xs">{t(`m.finance.category.${obligation.category}`)} · {t("m.finance.completedOn", { date: obligation.completed_at })}</p>
                </div>
              ))}
            </div>
          </details>
        )}
      </section>

      {/* Charts Row */}
      <div className="flex flex-col gap-8">
        {/* Revenue Trend Area Chart */}
        <div className="bg-white/70 backdrop-blur-md border border-white/40 shadow-xl rounded-3xl p-6 h-auto flex flex-col">
          <div className="mb-4 flex items-center justify-between gap-4 px-2">
            <div className="flex items-center gap-2">
              <Activity className="h-5 w-5 text-accent" />
              <div>
                <h3 className="font-1 text-xl font-bold text-[#142d1f]">{t("m.revenueTimeline")}</h3>
                <p className="text-xs text-foreground/50 mt-1">{t("m.finance.dailyRevenueTrends")}</p>
              </div>
            </div>
            <ChartHeaderExport
              targetId="revenue-timeline-chart"
              data={revenueByDay.map(({ dateLabel, food, drink, merchandise }) => ({
                Date: dateLabel,
                "Food revenue (RM)": food,
                "Drink revenue (RM)": drink,
                "Merchandise revenue (RM)": merchandise,
              }))}
              fileName="revenue-timeline"
            />
          </div>

          <CardFilters
            label={t("m.finance.filterRevenue")}
            timeframe={timelineTimeframe}
            onTimeframeChange={setTimelineTimeframe}
            startDate={timelineStartDate}
            onStartDateChange={setTimelineStartDate}
            endDate={timelineEndDate}
            onEndDateChange={setTimelineEndDate}
          />

            <div className="flex-1 w-full">
            <div id="revenue-timeline-chart" className="relative flex-1 w-full h-[320px]">
              {revenueByDay.length === 0 || revenueByDay.every(d => d.total === 0) ? (
                <ChartEmptyState message={t("m.noChartData", "No paid order data available for the selected filters.")} />
              ) : (
                <div style={{ width: '100%', height: '100%' }} aria-label={t("m.finance.chartDescription")} role="img">
                  <LineChart data={revenueByDay} margin={{ top: 16, right: 20, left: 36, bottom: 40 }} width={800} height={320}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(0,0,0,0.05)" />
                    <XAxis
                      dataKey="dateLabel"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: 'hsl(140, 20%, 40%)', fontSize: 12, fontWeight: 600 }}
                      dy={4}
                      label={{ value: t("m.finance.chartAxisDate"), position: "insideBottom", offset: -12 }}
                    />
                    <YAxis
                      width={110}
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: 'hsl(140, 20%, 40%)', fontSize: 11 }}
                      tickFormatter={(value: number) => formatMYR(value)}
                      label={{ value: t("m.finance.chartAxisRevenue"), angle: -90, position: "insideLeft" }}
                    />
                    <RechartsTooltip
                      labelFormatter={(label) => `${t("m.finance.chartTooltipDate")}: ${label}`}
                      formatter={(value, name) => [formatMYR(Number(value)), String(name)]}
                      contentStyle={{ borderRadius: '16px', border: 'none', boxShadow: '0 10px 25px rgba(0,0,0,0.1)', fontWeight: 'bold' }}
                    />
                    <Line type="monotone" dataKey="food" name={t("m.food")} stroke="#10b981" strokeWidth={3} dot={{ r: 3 }} activeDot={{ r: 6 }} />
                    <Line type="monotone" dataKey="drink" name={t("m.drink")} stroke="#3b82f6" strokeWidth={3} dot={{ r: 3 }} activeDot={{ r: 6 }} />
                    <Line type="monotone" dataKey="merchandise" name={t("m.merchandise")} stroke="#f59e0b" strokeWidth={3} dot={{ r: 3 }} activeDot={{ r: 6 }} />
                  </LineChart>
                  <div aria-label={t("m.finance.chartLegend", "Chart legend")} className="flex flex-wrap justify-center gap-x-6 gap-y-2 pt-3 text-xs font-semibold text-foreground/70">
                    <span className="inline-flex items-center gap-2"><span aria-hidden="true" className="h-0.5 w-5 rounded bg-emerald-500" />{t("m.food")}</span>
                    <span className="inline-flex items-center gap-2"><span aria-hidden="true" className="h-0.5 w-5 rounded bg-blue-500" />{t("m.drink")}</span>
                    <span className="inline-flex items-center gap-2"><span aria-hidden="true" className="h-0.5 w-5 rounded bg-amber-500" />{t("m.merchandise")}</span>
                  </div>
                </div>
              )}
            </div>
            <ChartCardFooter
              infoKey="guide.chart.revenue"
            />
          </div>
        </div>

        {/* Top Sellers Ranking Bar Chart */}
        <div className="bg-white/70 backdrop-blur-md border border-white/40 shadow-xl rounded-3xl p-6 flex flex-col">
          <div className="mb-4 flex flex-col sm:flex-row justify-between items-start sm:items-center px-2 gap-4">
            <div className="flex items-center gap-2">
              <TrendingUp className="h-5 w-5 text-blue-500" />
              <div>
                <h3 className="font-1 text-xl font-bold text-[#142d1f]">{t("m.topProfitDrivers")}</h3>
                <p className="text-xs text-foreground/50 mt-1">{t("m.topProfitDesc")}</p>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2 bg-white/80 rounded-full px-4 py-1.5 shadow-sm border border-foreground/5">
                <span className="text-xs font-semibold text-foreground/60 whitespace-nowrap">{t("m.showTop")}</span>
                <input 
                  type="number" 
                  min={1}
                  max={data?.items.length || 100}
                  className="w-12 h-6 bg-transparent border-b-2 border-primary/20 hover:border-primary/50 focus:border-primary text-sm font-bold outline-none text-center text-primary transition-colors"
                  value={topItemsCount || ""}
                  onChange={(e) => setTopItemsCount(parseInt(e.target.value) || 1)}
                  onBlur={(e) => {
                    let val = parseInt(e.target.value);
                    if (isNaN(val) || val < 1) val = 1;
                    const maxItems = data?.items.length || 100;
                    if (val > maxItems) val = maxItems;
                    setTopItemsCount(val);
                  }}
                />
                <span className="text-xs font-semibold text-foreground/60 mr-1">{t("m.itemsLabel")}</span>
                <button 
                  onClick={() => setTopItemsCount(data?.items.length || 100)}
                  className="text-[0.65rem] uppercase tracking-wider font-bold bg-primary/10 text-primary hover:bg-primary/20 px-2 py-1 rounded-full transition-colors"
                >
                  {t("m.all")}
                </button>
              </div>
              <ChartHeaderExport
                targetId="top-profit-drivers-chart"
                data={topItemsData}
                fileName="top-profit-drivers"
              />
            </div>
          </div>

          <CardFilters
            label={t("m.finance.filterTopProfitDrivers")}
            timeframe={driversTimeframe}
            onTimeframeChange={setDriversTimeframe}
            productType={driversProductType}
            onProductTypeChange={setDriversProductType}
            startDate={driversStartDate}
            onStartDateChange={setDriversStartDate}
            endDate={driversEndDate}
            onEndDateChange={setDriversEndDate}
          />

          <div className="flex flex-col">
            <div id="top-profit-drivers-chart" className="relative w-full" style={{ height: Math.max(320, topItemsCount * 32 + 80) }}>
              {topItemsData.length === 0 || topItemsData.every(d => d.profit === 0) ? (
                <ChartEmptyState message={t("m.noChartData", "No paid order data available for the selected filters.")} />
              ) : (
                <div style={{ width: '100%', height: '100%' }}>
                  <BarChart data={topItemsData} layout="vertical" margin={{ top: 16, right: 24, left: 36, bottom: 48 }} width={800} height={Math.max(320, topItemsCount * 32 + 80)}>
                    <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} stroke="rgba(0,0,0,0.05)" />
                    <XAxis
                      type="number"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: 'hsl(140, 20%, 40%)', fontSize: 12 }}
                      tickFormatter={(value: number) => formatMYR(value)}
                      label={{ value: t("m.finance.monthlyGrossProfit") + " (RM)", position: "insideBottom", offset: -10 }}
                    />
                    <YAxis
                      dataKey="name"
                      type="category"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: 'hsl(140, 20%, 40%)', fontSize: 11, fontWeight: 600 }}
                      width={140}
                      label={{ value: t("m.finance.menuItemAxis"), angle: -90, position: "insideLeft" }}
                    />
                    <RechartsTooltip
                      cursor={{fill: 'rgba(0,0,0,0.03)'}}
                      formatter={(value) => [formatMYR(Number(value)), t("m.finance.monthlyGrossProfit")]}
                      contentStyle={{ borderRadius: '16px', border: 'none', boxShadow: '0 10px 25px rgba(0,0,0,0.1)', fontWeight: 'bold' }}
                    />
                    <Bar dataKey="profit" name={`${t("m.finance.monthlyGrossProfit")} (RM)`} radius={[0, 4, 4, 0]} barSize={18}>
                      {topItemsData.map((entry, index) => {
                        const total = topItemsData.length;
                        const ratio = total <= 1 ? 1 : 1 - (index / (total - 1));
                        const hue = Math.round(0 + (45 - 0) * ratio);
                        const saturation = Math.round(75 + (95 - 75) * ratio);
                        const lightness = Math.round(35 + (50 - 35) * ratio);
                        return <Cell key={"cell-" + index} fill={"hsl(" + hue + ", " + saturation + "%, " + lightness + "%)"} />;
                      })}
                    </Bar>
                  </BarChart>
                </div>
              )}
            </div>
            <ChartCardFooter
              infoKey="guide.chart.profitDrivers"
            />
          </div>
        </div>
      </div>

      {/* ══ BUSINESS INTELLIGENCE SECTION ════════════════════════════════ */}
      <div className="space-y-6 pt-4 border-t border-gray-100">
        <div>
          <h2 className="text-2xl font-1 font-bold text-slate-800">
            {t("m.businessIntelligence", "Business Intelligence & Insights")}
          </h2>
          <p className="text-foreground/50 text-sm mt-1">
            {t("m.biDesc", "Data-driven answers to floor operations, customer satisfaction, and restocking schedules.")}
          </p>
        </div>

        <div className="space-y-8">
          {/* Card 1: Customer Satisfaction */}
          <div className="bg-white/70 backdrop-blur-md border border-white/40 shadow-xl rounded-3xl p-6 flex flex-col min-h-[400px]">
            <div className="mb-4 flex items-center justify-between gap-4 px-2">
              <div className="flex items-center gap-2">
                <PieChart className="w-5 h-5 text-indigo-500" />
                <div>
                  <h3 className="font-1 text-lg font-bold text-[#142d1f]">{t("m.finance.customerSatisfactionDimensions")}</h3>
                  <p className="text-xs text-foreground/50 mt-1">{t("m.finance.customerSatisfactionDescription")}</p>
                </div>
              </div>
              <ChartHeaderExport
                targetId="feedback-bi-chart"
                data={feedbackChartData}
                fileName="customer-satisfaction"
              />
            </div>

            <CardFilters
              label={t("m.finance.filterCustomerSatisfaction")}
              timeframe={feedbackTimeframe}
              onTimeframeChange={setFeedbackTimeframe}
              productType={feedbackProductType}
              onProductTypeChange={setFeedbackProductType}
              startDate={feedbackStartDate}
              onStartDateChange={setFeedbackStartDate}
              endDate={feedbackEndDate}
              onEndDateChange={setFeedbackEndDate}
            />
            
            <div className="flex-1 w-full h-[260px]">
              <div id="feedback-bi-chart" className="relative w-full h-full">
                {feedbackChartData.length === 0 || feedbackChartData.every(d => d.rating === 0) ? (
                  <ChartEmptyState message={t("m.noChartData", "No feedback ratings recorded for the selected filters.")} />
                ) : (
                  <div style={{ width: '100%', height: '100%' }}>
                    <BarChart data={feedbackChartData} margin={{ top: 10, right: 18, left: 12, bottom: 26 }} width={800} height={260}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(0,0,0,0.05)" />
                      <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill: 'hsl(140, 20%, 40%)', fontSize: 11, fontWeight: 600 }} />
                      <YAxis domain={[0, 5]} axisLine={false} tickLine={false} tick={{ fill: 'hsl(140, 20%, 40%)', fontSize: 11 }} />
                      <RechartsTooltip contentStyle={{ borderRadius: '16px', border: 'none', boxShadow: '0 10px 25px rgba(0,0,0,0.1)', fontWeight: 'bold' }} />
                      <Bar dataKey="rating" name="Rating" radius={[4, 4, 0, 0]} barSize={24}>
                        {feedbackChartData.map((entry, index) => {
                          const score = entry.rating;
                          const fill = score === 0 ? "#cbd5e1" : score < 3.0 ? "#ef4444" : score < 4.2 ? "#f59e0b" : "#10b981";
                          return <Cell key={`cell-${index}`} fill={fill} />;
                        })}
                      </Bar>
                    </BarChart>
                  </div>
                )}
              </div>
            </div>
            
            {satisfactionAdvice && (
              <div className="mt-3 p-3 bg-indigo-50 border border-indigo-100 rounded-2xl flex items-start gap-2.5">
                <Brain className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                <p className="text-xs font-semibold text-indigo-800 leading-relaxed">{satisfactionAdvice}</p>
              </div>
            )}
            <ChartCardFooter
              infoKey="guide.chart.feedback"
            />
          </div>

          {/* Card 2: Help Request Patterns */}
          <div className="bg-white/70 backdrop-blur-md border border-white/40 shadow-xl rounded-3xl p-6 flex flex-col min-h-[400px]">
            <div className="mb-4 flex items-center justify-between gap-4 px-2">
              <div className="flex items-center gap-2">
                <Bell className="w-5 h-5 text-amber-500" />
                <div>
                  <h3 className="font-1 text-lg font-bold text-[#142d1f]">{t("m.finance.floorAssistancePeakDays")}</h3>
                  <p className="text-xs text-foreground/50 mt-1">{t("m.finance.floorAssistanceDescription")}</p>
                </div>
              </div>
              <ChartHeaderExport
                targetId="assistance-bi-chart"
                data={helpRequestsData}
                fileName="staff-assistance-calls"
              />
            </div>

            <CardFilters
              label={t("m.finance.filterFloorAssistance")}
              timeframe={assistanceTimeframe}
              onTimeframeChange={setAssistanceTimeframe}
              productType={assistanceProductType}
              onProductTypeChange={setAssistanceProductType}
              startDate={assistanceStartDate}
              onStartDateChange={setAssistanceStartDate}
              endDate={assistanceEndDate}
              onEndDateChange={setAssistanceEndDate}
            />
            
            <div className="flex-1 w-full h-[260px]">
              <div id="assistance-bi-chart" className="relative w-full h-full">
                {helpRequestsData.length === 0 || helpRequestsData.every(d => d.count === 0) ? (
                  <ChartEmptyState message={t("m.noChartData", "No staff assistance requests recorded for the selected filters.")} />
                ) : (
                  <div style={{ width: '100%', height: '100%' }}>
                    <BarChart data={helpRequestsData} margin={{ top: 10, right: 18, left: 12, bottom: 26 }} width={800} height={260}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(0,0,0,0.05)" />
                      <XAxis dataKey="day" axisLine={false} tickLine={false} tick={{ fill: 'hsl(140, 20%, 40%)', fontSize: 11, fontWeight: 600 }} />
                      <YAxis axisLine={false} tickLine={false} tick={{ fill: 'hsl(140, 20%, 40%)', fontSize: 11 }} />
                      <RechartsTooltip contentStyle={{ borderRadius: '16px', border: 'none', boxShadow: '0 10px 25px rgba(0,0,0,0.1)', fontWeight: 'bold' }} />
                      <Bar dataKey="count" name="Assistance Calls" fill="#f59e0b" radius={[4, 4, 0, 0]} barSize={24} />
                    </BarChart>
                  </div>
                )}
              </div>
            </div>

            {peakHelpDayText && (
              <div className="mt-3 p-3 bg-amber-50 border border-amber-100 rounded-2xl flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <p className="text-xs font-semibold text-amber-800 leading-relaxed">{peakHelpDayText}</p>
              </div>
            )}
            <ChartCardFooter
              infoKey="guide.chart.assistance"
            />
          </div>

          {/* Card 3: Order Type Popularity Timeline */}
          <div className="bg-white/70 backdrop-blur-md border border-white/40 shadow-xl rounded-3xl p-6 flex flex-col min-h-[400px]">
            <div className="mb-4 flex items-center justify-between gap-4 px-2">
              <div className="flex items-center gap-2">
                <Utensils className="w-5 h-5 text-emerald-500" />
                <div>
                  <h3 className="font-1 text-lg font-bold text-[#142d1f]">{t("m.finance.orderPopularityTrends")}</h3>
                  <p className="text-xs text-foreground/50 mt-1">{t("m.finance.orderPopularityDescription")}</p>
                </div>
              </div>
              <ChartHeaderExport
                targetId="popularity-bi-chart"
                data={orderPopularityData}
                fileName="order-popularity-trends"
              />
            </div>

            <CardFilters
              label={t("m.finance.filterOrderPopularity")}
              timeframe={popularityTimeframe}
              onTimeframeChange={setPopularityTimeframe}
              productType={popularityProductType}
              onProductTypeChange={setPopularityProductType}
              startDate={popularityStartDate}
              onStartDateChange={setPopularityStartDate}
              endDate={popularityEndDate}
              onEndDateChange={setPopularityEndDate}
            />
            
            <div className="flex-1 w-full h-[300px]">
              <div id="popularity-bi-chart" className="relative w-full h-full">
                {orderPopularityData.length === 0 || orderPopularityData.every(d => d.dine_in === 0 && d.takeaway === 0 && d.delivery === 0 && d.pickup === 0 && d.counter === 0) ? (
                  <ChartEmptyState message={t("m.noChartData", "No paid orders found for the selected filters.")} />
                ) : (
                  <div style={{ width: '100%', height: '100%' }}>
                    <LineChart data={orderPopularityData} margin={{ top: 10, right: 18, left: 12, bottom: 16 }} width={800} height={300}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(0,0,0,0.05)" />
                      <XAxis dataKey="date" axisLine={false} tickLine={false} tick={{ fill: 'hsl(140, 20%, 40%)', fontSize: 11, fontWeight: 600 }} />
                      <YAxis axisLine={false} tickLine={false} tick={{ fill: 'hsl(140, 20%, 40%)', fontSize: 11 }} />
                      <RechartsTooltip contentStyle={{ borderRadius: '16px', border: 'none', boxShadow: '0 10px 25px rgba(0,0,0,0.1)', fontWeight: 'bold' }} />
                      <Legend verticalAlign="bottom" height={32} wrapperStyle={{ fontSize: '12px', fontWeight: 'bold', paddingTop: '8px' }} />
                      <Line type="monotone" dataKey="dine_in" name={t("pos.orderTypeDineIn")} stroke="#10b981" strokeWidth={3} dot={{ r: 4 }} activeDot={{ r: 6 }} />
                      <Line type="monotone" dataKey="takeaway" name={t("pos.orderTypeTakeaway")} stroke="#f59e0b" strokeWidth={3} dot={{ r: 4 }} activeDot={{ r: 6 }} />
                      <Line type="monotone" dataKey="delivery" name={t("pos.orderTypeDelivery")} stroke="#3b82f6" strokeWidth={3} dot={{ r: 4 }} activeDot={{ r: 6 }} />
                      <Line type="monotone" dataKey="pickup" name={t("pos.orderTypePickup")} stroke="#8b5cf6" strokeWidth={3} dot={{ r: 4 }} activeDot={{ r: 6 }} />
                      <Line type="monotone" dataKey="counter" name={t("pos.orderTypeCounter")} stroke="#ec4899" strokeWidth={3} dot={{ r: 4 }} activeDot={{ r: 6 }} />
                    </LineChart>
                  </div>
                )}
              </div>
            </div>
            <ChartCardFooter
              infoKey="guide.chart.orderTypes"
            />
          </div>

          {/* Card 4: Inventory Restocking Forecast */}
          <div className="bg-white/70 backdrop-blur-md border border-white/40 shadow-xl rounded-3xl p-6 flex flex-col min-h-[400px]">
            <div className="mb-4 flex items-center justify-between gap-4 px-2">
              <div className="flex items-center gap-2">
                <PackageOpen className="w-5 h-5 text-rose-500" />
                <div>
                  <h3 className="font-1 text-lg font-bold text-[#142d1f]">{t("m.finance.stockDepletionForecast")}</h3>
                  <p className="text-xs text-foreground/50 mt-1">{t("m.finance.stockDepletionDescription")}</p>
                </div>
              </div>
              <ChartHeaderExport
                targetId="stock-depletion-table"
                data={restockingForecastData}
                fileName="stock-depletion-forecast"
              />
            </div>

            <CardFilters
              label={t("m.finance.filterStockDepletion")}
              timeframe={stockTimeframe}
              onTimeframeChange={setStockTimeframe}
              productType={stockProductType}
              onProductTypeChange={setStockProductType}
              startDate={stockStartDate}
              onStartDateChange={setStockStartDate}
              endDate={stockEndDate}
              onEndDateChange={setStockEndDate}
            />
            
            <div id="stock-depletion-table" className="flex-1 overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-gray-200/50 text-slate-500 text-xs font-semibold uppercase tracking-wider">
                    <th className="pb-3 pl-2">{t("m.finance.ingredient")}</th>
                    <th className="pb-3 text-right">{t("m.currStock")}</th>
                    <th className="pb-3 text-right">{t("m.finance.burnRateDay")}</th>
                    <th className="pb-3 text-right">{t("m.finance.estimatedDaysLeft")}</th>
                    <th className="pb-3 text-right pr-2">{t("m.finance.actionRecommendation")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 text-sm text-slate-700 font-medium">
                  {restockingForecastData.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-gray-400 italic">{t("m.finance.noInventoryConsumption")}</td>
                    </tr>
                  ) : restockingForecastData.map((item) => {
                    const daysLeft = item.days_remaining;
                    const badgeClass = daysLeft === null ? "bg-slate-100 text-slate-700" : daysLeft < 3 ? "bg-red-100 text-red-800" : daysLeft < 7 ? "bg-amber-100 text-amber-800" : "bg-green-100 text-green-800";
                    return (
                      <tr key={item.id} className="hover:bg-slate-50/50 transition-colors">
                        <td className="py-4 pl-2 font-semibold text-slate-800">{item.name}</td>
                        <td className="py-4 text-right">{item.current_stock.toFixed(1)} {item.unit}</td>
                        <td className="py-4 text-right text-gray-500">{item.burn_rate_day.toFixed(2)} {item.unit}{t("m.finance.perDay")}</td>
                        <td className="py-4 text-right">
                          {daysLeft === null ? t("m.finance.noUsage") : t("m.finance.daysLeft", { count: daysLeft })}
                        </td>
                        <td className="py-4 text-right pr-2">
                          <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold ${badgeClass}`}>
                            {item.recommendation}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <ChartCardFooter
              infoKey="guide.chart.restock"
            />
          </div>
        </div>
      </div>
        </>
      )}
    </div>
  );
};
