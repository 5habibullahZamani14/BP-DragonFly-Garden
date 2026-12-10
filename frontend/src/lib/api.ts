/*
 * api.ts — Centralised HTTP client for all backend requests.
 *
 * Every API call in the application goes through this file. I wrote it this
 * way for two reasons:
 *   1. It keeps the base URL in one place. Changing VITE_API_BASE in the
 *      environment is enough to point the whole app at a different server.
 *   2. Role-specific requests append qr_code only when the caller passes it.
 *      Generic management and public requests stay clean unless an explicit
 *      QR context is required.
 *
 * The safeFetch function throws on any non-2xx HTTP status so callers can
 * use try/catch or let errors propagate to the component's error boundary.
 *
 * The generic api object at the bottom (api.get, api.post, etc.) is a
 * convenience wrapper for the management dashboard which makes many one-off
 * requests that do not need the role QR code appended.
 */

import type { ItemOptionGroup, Order as BaseOrder } from "./menu-data";

export type OrderType = "DINE_IN" | "TAKEAWAY" | "PICKUP" | "DELIVERY" | "COUNTER";

export type Order = BaseOrder & {
  order_type?: OrderType;
  table_id?: number;
  customer_name?: string;
  customer_phone?: string;
  collection_time?: string;
  delivery_address?: string;
  daily_ticket_number?: number;
  order_remarks?: string;
  service_charge_rate?: number;
  vat_rate?: number;
};

export interface OrderApprovalShortage {
  inventoryItemId: number;
  name: string;
  unit?: string;
  currentStock: number;
  requiredAmount: number;
  shortfall: number;
}

export interface LargeOrderApprovalRequest {
  id: number;
  table_id: number;
  table_number: string;
  requested_at: string;
  required_confirmation: string;
  items: {
    menu_item_id: number;
    quantity: number;
    item_name: string;
    notes?: string | null;
  }[];
  shortages: OrderApprovalShortage[];
}

/*
 * Production is served by the backend, so requests stay on the current origin.
 * During development Vite proxies requests to the local backend; a non-loopback
 * VITE_API_BASE can still point at a separate development backend.
 */
export const API_BASE = (() => {
  if (import.meta.env.PROD) return "";

  const configuredBase = import.meta.env.VITE_API_BASE?.trim();
  if (!configuredBase) return "";

  try {
    const url = new URL(configuredBase, window.location.origin);
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "0.0.0.0") return "";
    return url.origin;
  } catch {
    return configuredBase;
  }
})();

const getApiErrorMessage = (body: unknown): string | undefined => {
  if (typeof body === "string") return body;
  if (!body || typeof body !== "object") return undefined;
  if ("message" in body && typeof body.message === "string") return body.message;
  if ("error" in body && typeof body.error === "string") return body.error;
  return undefined;
};

/*
 * safeFetch wraps the native fetch API with error handling and JSON parsing.
 * Any non-2xx response throws an Error with the HTTP status code and text,
 * so calling code can display or log the failure without inspecting the raw
 * Response object.
 */
const clearLegacyBrowserTokens = () => {
  if (typeof window === "undefined") return;
  for (const storageKey of [
    "managerLogin",
    "managerSessionLock",
    "paymentCounterLogin",
    "paymentCounterSessionLock",
  ]) {
    try {
      const savedLogin = localStorage.getItem(storageKey);
      if (!savedLogin) continue;
      const parsed: unknown = JSON.parse(savedLogin);
      if (parsed && typeof parsed === "object" && "token" in parsed) {
        localStorage.removeItem(storageKey);
      }
    } catch {
      localStorage.removeItem(storageKey);
    }
  }
};

clearLegacyBrowserTokens();

const safeFetch = async <T>(path: string, init?: RequestInit, _qr?: string, timeoutMs?: number): Promise<T> => {
  const url = `${API_BASE}${path}`;

  const headers = new Headers(init?.headers);
  const finalInit: RequestInit = {
    ...init,
    headers,
    cache: init?.cache ?? "no-store",
    credentials: init?.credentials ?? "include",
  };

  const controller = timeoutMs ? new AbortController() : null;
  let didTimeout = false;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let abortFromCaller: (() => void) | undefined;
  if (controller && timeoutMs) {
    timeoutId = setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, timeoutMs);
    if (init?.signal) {
      abortFromCaller = () => controller.abort();
      if (init.signal.aborted) abortFromCaller();
      else init.signal.addEventListener("abort", abortFromCaller, { once: true });
    }
  }

  try {
    const res = await fetch(url, {
      ...finalInit,
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) {
      let errorMessage = `API Error: ${res.status} ${res.statusText}`;
      let errorBody: unknown = null;
      try {
        errorBody = await res.json();
        errorMessage = getApiErrorMessage(errorBody) || errorMessage;
      } catch {
        // Ignore JSON parse failures and keep the default status text.
      }
      const err = new Error(errorMessage) as Error & { status?: number; body?: unknown };
      err.status = res.status;
      err.body = errorBody;
      throw err;
    }
    return (await res.json()) as T;
  } catch (error) {
    if (didTimeout) throw new Error(`Request timed out after ${timeoutMs}ms`);
    throw error;
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    if (abortFromCaller) init?.signal?.removeEventListener("abort", abortFromCaller);
  }
};

/*
 * Old releases stored bearer credentials in localStorage. Remove those records
 * once on upgrade; the replacement session cookie is HttpOnly and unreadable to JS.
 */

// ── Type definitions ──────────────────────────────────────────────────────────

type PaymentMethod = { id: number; name: string };

/*
 * PaymentOrder extends the base Order type with payment-specific fields:
 * VAT rate, service charge, payment status, totals, and the payments array.
 */
export type PaymentOrder = Order & {
  table_id: number;
  vat_rate: number;
  service_charge_rate: number;
  payment_status: "unpaid" | "partially_paid" | "paid" | "cancelled";
  total_with_vat: number;
  service_charge_amount: number;
  vat_amount: number;
  rounding_amount: number;
  total_paid: number;
  remaining: number;
  created_at: string;
  payments?: Array<{
    id: number;
    amount_paid: number;
    payment_date: string;
    employee_id?: string;
    employee_name?: string;
    payment_method: string;
  }>;
};

type PaymentPayload = {
  payment_method_id: number;
  amount_paid: number;
  employee_id?: string;
  employee_name?: string;
};

type SplitPaymentPayload = {
  payment_method_id: number;
  split_items: Record<number, number>;
  employee_id?: string;
  employee_name?: string;
};

type VatPayload = {
  vat_rate: number;
  employee_id: string;
  employee_name: string;
};

type AddOrderItemPayload = {
  menu_item_id: number;
  quantity: number;
  employee_id?: string;
  employee_name?: string;
};

type CounterOrderPayload = {
  table_id: number;
  order_type: string;
  customer_name?: string;
  customer_phone?: string;
  collection_time?: string;
  delivery_address?: string;
  parent_order_id?: number;
  order_remarks?: string;
  items: { 
    menu_item_id: number; 
    quantity: number; 
    notes?: string;
    options?: SelectedOption[];
  }[];
  silent?: boolean;
};

type ApiBody = Record<string, unknown> | unknown[] | null;

export type ManagementSettings = {
  work_hours?: {
    start: string;
    end: string;
    open_days?: number[];
    first_day_of_week?: "sunday" | "monday" | "saturday";
  };
  captive_portal_target?: string;
  hotspot_ssid?: string;
  hotspot_password?: string;
  hotspot_security?: string;
  [key: string]: unknown;
};

export type EmployeeRecord = {
  id: number;
  employee_id: string;
  name: string;
  department?: string;
  salary?: number;
  bonuses?: number;
  shift_start?: string;
  shift_end?: string;
  employment_type?: string;
  contact_info?: string;
  hire_date?: string;
  is_archived?: number;
  has_payment_counter_pin?: number;
};

export type EmployeePayload = {
  name?: string;
  department?: string;
  salary?: number;
  bonuses?: number;
  shift_start?: string;
  shift_end?: string;
  employment_type?: string;
  contact_info?: string;
  is_archived?: number;
  payment_counter_pin?: string;
};

export type InventoryItem = {
  id: number;
  name: string;
  category: string;
  unit: string;
  current_stock: number;
  max_stock: number;
  low_stock_threshold_percent: number;
  usage_unit?: string;
  usage_conversion?: number;
};

export type InventoryPayload = {
  name?: string;
  category?: string;
  unit?: string;
  current_stock?: number;
  max_stock?: number;
  low_stock_threshold_percent?: number;
  usage_unit?: string;
  usage_conversion?: number;
};

export type RecipeIngredient = {
  inventory_item_id: number | string;
  quantity_required: number | string;
};

export type Recipe = {
  id: number;
  ingredients?: RecipeIngredient[];
};

export type LogEntry = {
  id: number;
  timestamp: string;
  category: string;
  action: string;
  actor_name?: string;
  target_name?: string;
  target_id?: number | string;
  details?: string;
};

export type TableRecord = {
  id: number;
  table_number: string;
  qr_code: string;
  ordering_url?: string;
  qr_svg?: string;
};

export type TablePayload = {
  table_number: string;
};

export type ManagerProfile = {
  id: string;
  name: string;
  email: string;
  phone: string;
};

export type FinanceObligation = {
  id: number;
  name: string;
  category: string;
  amount_cents: number;
  amount_is_estimate: boolean;
  due_date: string;
  due_day: number;
  cadence: "monthly" | "quarterly" | "yearly" | "once";
  reminder_days_before: number;
  enabled: boolean;
  reminders_enabled: boolean;
  forecast_enabled: boolean;
  notes: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  last_paid_date: string | null;
  last_paid_amount_cents: number | null;
};

export type FinanceData = {
  orders: {
    id: number;
    total_price: number;
    order_type: string;
    table_id: number | null;
    parent_order_id?: number | null;
    created_at: string;
  }[];
  items: {
    id: number;
    name: string;
    price: number;
    total_sold: number;
    unit_cost: number;
    profit_margin: number;
    type?: string;
  }[];
  order_items: {
    order_id: number;
    menu_item_id: number;
    quantity: number;
    price_at_order_time: number;
    type: string;
    created_at: string;
  }[];
  feedbacks: {
    rating_staff: number | null;
    rating_app: number | null;
    rating_cleanliness: number | null;
    rating_food: number | null;
    rating_atmosphere: number | null;
    rating_value: number | null;
    created_at: string;
    order_id: number | null;
  }[];
  help_stats: {
    day_of_week: string;
    count: number;
  }[];
  inventory_forecast: {
    id: number;
    name: string;
    current_stock: number;
    max_stock: number;
    unit: string;
    burn_rate_day: number;
    days_remaining: number | null;
    linked_types: string;
  }[];
  recipe_ingredients: {
    menu_item_id: number;
    inventory_item_id: number;
    quantity_required: number;
  }[];
  help_requests: {
    table_id: number;
    requested_at: string;
  }[];
  expenses: {
    id: number;
    expense_date: string;
    category: string;
    description: string;
    amount_cents: number;
    amount: number;
    obligation_payment_id: number | null;
    created_at: string;
  }[];
  obligations: FinanceObligation[];
};

// ── Menu ─────────────────────────────────────────────────────────────────────

/* fetchMenu returns available items by default, or the full menu when requested. */
export const fetchMenu = async (all?: boolean, timeoutMs?: number): Promise<MenuItem[]> => {
  const query = all ? "?all=true" : "";
  return await safeFetch<MenuItem[]>(`/menu${query}`, undefined, undefined, timeoutMs);
};

export interface MenuItem {
  id: number;
  name: string;
  description: string;
  price: number;
  category_id: number;
  category_name: string;
  image_url: string | null;
  pattern_id?: number | null;
  pattern_image_url?: string | null;
  repo_image_id?: number | null;
  repo_image_url?: string | null;
  default_pattern_image_url?: string | null;
  is_available: boolean;
  is_popular: boolean;
  is_promo: boolean;
  promo_label: string | null;
  promo_affects_price: boolean;
  promo_discount_percent: number | null;
  is_sold_out?: boolean;
  option_groups?: ItemOptionGroup[];
  card_size?: "normal" | "large" | "extra_large";
  type?: 'food' | 'drink' | 'merchandise';
  is_dynamic_price?: boolean;
  notes?: string;
}

export type MenuItemType = NonNullable<MenuItem["type"]>;
export type MenuCardSize = NonNullable<MenuItem["card_size"]>;

export interface Pattern {
  id: number;
  name: string;
  image_url: string;
  opacity?: number;
  zoom?: number;
  rotation?: number;
  flip_horizontal?: number;
  flip_vertical?: number;
  fade_direction?: 'none' | 'right-to-left' | 'left-to-right' | 'top-to-bottom' | 'bottom-to-top';
  fade_intensity?: number;
}

export interface RepoImage {
  id: number;
  section_id: number;
  name: string;
  image_url: string;
  size_bytes: number;
  created_at: string;
}

export interface RepoSection {
  id: number;
  name: string;
  display_order: number;
  max_bytes: number;
  created_at: string;
  images: RepoImage[];
}

export type Recommendation = Pick<MenuItem, "id" | "name" | "price"> &
  Partial<Pick<MenuItem, "description" | "category_id" | "category_name" | "image_url" | "option_groups" | "is_promo" | "promo_affects_price" | "promo_discount_percent">> & {
  co_occurrences: number;
  is_fallback?: boolean;
};

export const fetchRecommendations = async (cartItemIds: number[]): Promise<Recommendation[]> => {
  if (cartItemIds.length === 0) return [];
  return await safeFetch(`/menu/recommendations?cart_items=${cartItemIds.join(',')}`);
};

export type MenuItemPayload = {
  name: string;
  description?: string;
  price?: number;
  category_id: number;
  image_url?: string | null;
  pattern_id?: number | null;
  repo_image_id?: number | null;
  is_available?: boolean;
  is_popular?: boolean;
  is_promo?: boolean;
  promo_label?: string | null;
  promo_affects_price?: boolean;
  promo_discount_percent?: number | null;
  card_size?: "normal" | "large" | "extra_large";
  is_dynamic_price?: boolean;
  type?: MenuItemType;
};

export const createMenuItem = async (data: MenuItemPayload) =>
  safeFetch<MenuItem>("/management/menu", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });

export const updateMenuItem = async (id: number, data: Partial<MenuItemPayload>) =>
  safeFetch<MenuItem>(`/management/menu/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });

export const deleteMenuItem = async (id: number) =>
  safeFetch<{ success: boolean }>(`/management/menu/${id}`, { method: "DELETE" });

export const uploadMenuItemImage = async (id: number, file: Blob) => {
  const formData = new FormData();
  formData.append("image", file, "image.jpg");
  return safeFetch<{ success: boolean; image_url: string; repo_image_id: number | null }>(`/management/menu/${id}/image`, {
    method: "POST",
    body: formData,
  });
};

export const deleteMenuItemImage = async (id: number) =>
  safeFetch<{ success: boolean }>(`/management/menu/${id}/image`, { method: "DELETE" });

export interface PromotionTemplate {
  id: number;
  promo_label: string;
  promo_affects_price: boolean;
  promo_discount_percent: number | null;
}

export const fetchPromotionTemplates = async () =>
  safeFetch<PromotionTemplate[]>("/management/promotions");

export const createPromotionTemplate = async (data: Omit<PromotionTemplate, "id">) =>
  safeFetch<{ id: number; success: boolean }>("/management/promotions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

export const deletePromotionTemplate = async (id: number) =>
  safeFetch<{ success: boolean }>(`/management/promotions/${id}`, {
    method: "DELETE",
  });

export const applyPromotionToAll = async (data: Omit<PromotionTemplate, "id">) =>
  safeFetch<{ success: boolean }>("/management/promotions/apply-all", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

export const applyDefaultCardSize = async (card_size: "normal" | "large" | "extra_large") =>
  safeFetch<{ success: boolean }>(`/management/menu/apply-default-card-size`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ card_size })
  });

export const fetchPatterns = async (): Promise<Pattern[]> =>
  safeFetch<Pattern[]>("/management/patterns");

export const fetchPublicPatterns = async (): Promise<Pattern[]> =>
  safeFetch<Pattern[]>("/menu/patterns");

export const fetchPublicSettings = async (): Promise<ManagementSettings> =>
  safeFetch<ManagementSettings>("/management/settings/public");

export const uploadMenuItemPatternImage = async (id: number, file: Blob, name?: string) => {
  const formData = new FormData();
  formData.append("image", file, name || "pattern.jpg");
  return safeFetch<{ success: boolean; pattern_id: number; image_url: string }>(`/management/menu/${id}/pattern`, {
    method: "POST",
    body: formData,
  });
};

export const createPattern = async (file: Blob, name?: string) => {
  const formData = new FormData();
  formData.append("image", file, name || "pattern.jpg");
  if (name) formData.append("name", name);
  return safeFetch<{ success: boolean; pattern: Pattern }>(`/management/patterns`, {
    method: "POST",
    body: formData,
  });
};

export const deletePattern = async (id: number) =>
  safeFetch<{ success: boolean }>(`/management/patterns/${id}`, { method: "DELETE" });

export const fetchRepoSections = async (): Promise<RepoSection[]> =>
  safeFetch<RepoSection[]>(`/management/repo-sections`);

export const createRepoSection = async (name: string, maxBytes: number) =>
  safeFetch<RepoSection>(`/management/repo-sections`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, max_bytes: maxBytes }),
  });

export const updateRepoSection = async (id: number, data: { name?: string; max_bytes?: number }) =>
  safeFetch<RepoSection>(`/management/repo-sections/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

export const deleteRepoSection = async (id: number) =>
  safeFetch<{ success: boolean }>(`/management/repo-sections/${id}`, {
    method: "DELETE",
  });

export const uploadRepoImage = async (sectionId: number, file: Blob, name?: string) => {
  const formData = new FormData();
  formData.append("image", file, name || "repo-image.jpg");
  return safeFetch<{ success: boolean; repo_image: RepoImage }>(`/management/repo-sections/${sectionId}/images`, {
    method: "POST",
    body: formData,
  });
};

export const deleteRepoImage = async (id: number) =>
  safeFetch<{ success: boolean }>(`/management/repo-images/${id}`, {
    method: "DELETE",
  });

export const assignMenuItemRepoImage = async (itemId: number, repoImageId: number | null) =>
  safeFetch<{ success: boolean }>(`/management/menu/${itemId}/repo-image`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ repo_image_id: repoImageId }),
  });

export const updatePattern = async (id: number, data: Partial<Pattern>) =>
  safeFetch<{ success: boolean; pattern: Pattern }>(`/management/patterns/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });

export interface Category {
  id: number;
  name: string;
  display_order: number;
}

export const fetchCategories = async (): Promise<Category[]> =>
  safeFetch<Category[]>("/menu/categories");

export const createCategory = async (name: string): Promise<Category> =>
  safeFetch<Category>("/management/categories", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });

export const updateCategory = async (id: number, data: { name?: string; display_order?: number }): Promise<{ success: boolean }> =>
  safeFetch<{ success: boolean }>(`/management/categories/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

export const deleteCategory = async (id: number): Promise<{ success: boolean; fallback_category_id: number }> =>
  safeFetch<{ success: boolean; fallback_category_id: number }>(`/management/categories/${id}`, { method: "DELETE" });

export const reorderCategories = async (order: { id: number; display_order: number }[]): Promise<{ success: boolean }> =>
  safeFetch<{ success: boolean }>("/management/categories/reorder", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ order }),
  });

// ── Item Option Groups & Options ──────────────────────────────────────────────

export type { ItemOption, ItemOptionGroup } from "./menu-data";

/** Fetch all option groups (+ options) for a single menu item. */
export const fetchItemOptions = async (menuItemId: number) =>
  safeFetch<import("./menu-data").ItemOptionGroup[]>(`/management/menu/${menuItemId}/options`);

export const createOptionGroup = async (
  menuItemId: number,
  data: { name: string; is_required?: boolean; is_multi_select?: boolean }
) =>
  safeFetch<import("./menu-data").ItemOptionGroup>(`/management/menu/${menuItemId}/option-groups`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

export const updateOptionGroup = async (
  groupId: number,
  data: { name?: string; is_required?: boolean; is_multi_select?: boolean }
) =>
  safeFetch<{ success: boolean }>(`/management/menu/option-groups/${groupId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

export const deleteOptionGroup = async (groupId: number) =>
  safeFetch<{ success: boolean }>(`/management/menu/option-groups/${groupId}`, { method: "DELETE" });

export const createOption = async (groupId: number, data: { label: string; price_delta?: number }) =>
  safeFetch<import("./menu-data").ItemOption>(`/management/menu/option-groups/${groupId}/options`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

export const updateOption = async (optionId: number, data: { label?: string; price_delta?: number }) =>
  safeFetch<{ success: boolean }>(`/management/menu/options/${optionId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

export const deleteOption = async (optionId: number) =>
  safeFetch<{ success: boolean }>(`/management/menu/options/${optionId}`, { method: "DELETE" });

/** A single customer selection from one option group, stored in CartLine. */
export type SelectedOption = {
  groupId: number;
  groupName: string;
  optionId: number;
  optionLabel: string;
  priceDelta: number;
};


/* Exchange the printed table QR credential for a session, or read the current session. */
export const fetchTable = async (qr: string, timeoutMs?: number) => {
  if (/^table-[a-f0-9]{64}$/i.test(qr)) {
    return safeFetch<{ id: number; table_number: string }>("/tables/qr/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ qr_code: qr }),
    }, undefined, timeoutMs);
  }
  return safeFetch<{ id: number; table_number: string }>("/tables/current", undefined, undefined, timeoutMs);
};

// ── Payment counter ───────────────────────────────────────────────────────────

export const fetchUnpaidOrders = async (qr: string): Promise<PaymentOrder[]> => {
  const data = await safeFetch<PaymentOrder[]>("/payments/unpaid", undefined, qr);
  return data || [];
};

export const fetchPaidOrders = async (qr: string): Promise<PaymentOrder[]> => {
  const data = await safeFetch<PaymentOrder[]>("/payments/paid", undefined, qr);
  return data || [];
};

export const setPaymentMenuItemAvailability = async (
  qr: string,
  menuItemId: number,
  isAvailable: boolean,
): Promise<{ id: number; is_available: boolean }> => {
  return await safeFetch<{ id: number; is_available: boolean }>(`/payments/menu-items/${menuItemId}/availability`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_available: isAvailable }),
  }, qr);
};

export const fetchPaymentMethods = async (qr: string): Promise<PaymentMethod[]> => {
  const data = await safeFetch<PaymentMethod[]>("/payments/methods", undefined, qr);
  return data || [];
};

export const processPayment = async (qr: string, orderId: number, paymentData: PaymentPayload): Promise<PaymentOrder | null> => {
  return await safeFetch("/payments/" + orderId + "/payments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(paymentData),
  }, qr);
};

export const processSplitPayment = async (
  qr: string,
  orderId: number,
  paymentData: SplitPaymentPayload
): Promise<{ split_receipt: PaymentOrder | null; parent_order: PaymentOrder | null } | null> => {
  return await safeFetch(`/payments/${orderId}/split`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(paymentData),
  }, qr);
};

export const updateOrderItemQuantity = async (
  qr: string,
  orderId: number,
  orderItemId: number,
  quantity: number,
  employee: { employee_id: string; employee_name: string }
): Promise<PaymentOrder | null> => {
  return await safeFetch(`/payments/${orderId}/items/${orderItemId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ quantity, ...employee }),
  }, qr);
};

export const updateVAT = async (qr: string, orderId: number, vatData: VatPayload): Promise<PaymentOrder | null> => {
  return await safeFetch("/payments/" + orderId + "/vat", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(vatData),
  }, qr);
};

export const archivePaidOrders = async (qr: string): Promise<{ archived_count: number } | null> => {
  return await safeFetch("/payments/archive", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  }, qr);
};

export const printFinalBill = async (qr: string, orderId: number, cashierName: string): Promise<PaymentOrder | null> => {
  return await safeFetch(`/orders/${orderId}/checkout`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cashierName }),
  }, qr);
};

export const cancelOrder = async (qr: string, orderId: number, body: { employee_id?: string; employee_name?: string }): Promise<PaymentOrder | null> => {
  return await safeFetch(`/orders/${orderId}/cancel`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, qr);
};

export interface StaffAssistanceRequest {
  id: number;
  table_id: number;
  table_number: string;
  requested_at: string;
  acknowledged_at?: string | null;
  acknowledged_by_id?: string | null;
  acknowledged_by_name?: string | null;
  archived_at?: string | null;
}

export const fetchStaffAssistanceRequests = async (qr: string): Promise<StaffAssistanceRequest[]> => {
  return await safeFetch<StaffAssistanceRequest[]>("/orders/call-waiter/today", undefined, qr);
};

export const acknowledgeStaffAssistanceRequest = async (
  qr: string,
  requestId: number,
  body: { employee_id: string; employee_name: string }
): Promise<StaffAssistanceRequest> => {
  return await safeFetch<StaffAssistanceRequest>(`/orders/call-waiter/${requestId}/acknowledge`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, qr);
};

export const createCounterOrder = async (
  qr: string,
  body: CounterOrderPayload
): Promise<Order> => {
  return await safeFetch<Order>("/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, qr);
};

// ── Customer orders ───────────────────────────────────────────────────────────

export const placeOrder = async (
  qr: string,
  body: {
    table_id: number;
    items: { menu_item_id: number; quantity: number; notes?: string; options?: SelectedOption[] }[];
  }
): Promise<Order> => {
  return await safeFetch<Order>("/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, qr);
};

export const requestLargeOrderApproval = async (
  qr: string,
  body: {
    table_id: number;
    items: { menu_item_id: number; quantity: number; notes?: string; options?: SelectedOption[] }[];
  },
): Promise<{ id: number; table_id: number; status: "pending"; requested_at: string }> =>
  safeFetch<{ id: number; table_id: number; status: "pending"; requested_at: string }>("/orders/approval-requests", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, qr);

export const fetchLargeOrderApprovalRequests = (qr: string): Promise<LargeOrderApprovalRequest[]> =>
  safeFetch<LargeOrderApprovalRequest[]>("/orders/approval-requests", undefined, qr);

export const approveLargeOrderRequest = (
  qr: string,
  requestId: number,
  confirmationText: string,
): Promise<{ order: Order; requestId: number }> =>
  safeFetch<{ order: Order; requestId: number }>(`/orders/approval-requests/${requestId}/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirmation_text: confirmationText }),
  }, qr);

export const rejectLargeOrderRequest = (
  qr: string,
  requestId: number,
): Promise<{ id: number; status: "rejected" }> =>
  safeFetch<{ id: number; status: "rejected" }>(`/orders/approval-requests/${requestId}/reject`, { method: "POST" }, qr);

export const refreshOrder = async (qr: string, id: number) =>
  safeFetch<Order>(`/orders/${id}`, undefined, qr);

export const fetchActiveOrdersForTable = async (tableId: number, qr: string): Promise<Order[]> =>
  safeFetch<Order[]>(`/orders/by-table/${tableId}`, undefined, qr);

export const markItemStatus = async (qrCode: string, orderId: number, itemId: number, status: string) => {
  return safeFetch<Order>(`/orders/${orderId}/items/${itemId}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status })
  }, qrCode);
};

export const callStaff = async (table_id: number) => {
  return safeFetch<{success: boolean}>('/orders/call-waiter', {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ table_id })
  });
};

// ── Customer feedback ───────────────────────────────────────────────────────

export type FeedbackRatings = {
  staff: number | null;
  app: number | null;
  cleanliness: number | null;
  food: number | null;
  atmosphere: number | null;
  value: number | null;
};

export type CustomerFeedback = {
  id: number;
  table_id: number | null;
  table_number: string | null;
  order_id: number | null;
  sender_name: string;
  sender_email: string | null;
  comment: string;
  ratings: FeedbackRatings;
  rating_staff: number | null;
  rating_app: number | null;
  rating_cleanliness: number | null;
  rating_food: number | null;
  rating_atmosphere: number | null;
  rating_value: number | null;
  suggestion_tags: string[];
  status: "active" | "archived";
  manager_response: string | null;
  responded_at: string | null;
  created_at: string;
  archived_at: string | null;
  images: { id: number; image_url: string; display_order: number }[];
};

export type FeedbackSubmitResult = {
  id: number;
  feedback: CustomerFeedback;
};

export type FeedbackAnalysisFinding = {
  id: number;
  run_id: number;
  category: string;
  title: string;
  description: string;
  priority: string;
  evidence_json?: string;
  evidence?: Record<string, unknown>;
  status: "pending" | "accepted" | "declined";
  decided_at?: string | null;
};

export type FeedbackAnalysisResponse = {
  run: {
    id: number;
    period_from: string | null;
    period_to: string | null;
    feedback_count: number;
    created_at: string;
    analysis_method?: string;
  } | null;
  summary: {
    feedback_count?: number;
    overall_sentiment?: string;
    dimension_averages?: Record<string, { label: string; average: number | null; count: number }>;
    top_keywords?: { word: string; count: number }[];
    negative_count?: number;
    ai_analysis?: string;
  } | null;
  findings: FeedbackAnalysisFinding[];
  analysis_method?: string;
};

export const submitFeedback = async (_qr: string, formData: FormData): Promise<FeedbackSubmitResult> => {
  const url = `${API_BASE}/orders/feedback`;
  const res = await fetch(url, { method: "POST", body: formData, credentials: "include" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || `API Error: ${res.status}`) as Error & {
      error?: string;
      words?: string[];
    };
    err.error = data.error;
    (err as Error & { words?: string[] }).words = data.words;
    throw err;
  }
  return data as FeedbackSubmitResult;
};

export const fetchMyFeedback = async (
  qr: string,
  // view_token is accepted only to migrate references saved by older releases.
  entries: { id: number; view_token?: string }[],
): Promise<CustomerFeedback[]> =>
  safeFetch<CustomerFeedback[]>(
    "/orders/feedback/mine",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entries }),
    },
    qr,
  );

export const fetchManagerFeedback = async (params?: {
  status?: string;
  from?: string;
  to?: string;
}): Promise<CustomerFeedback[]> => {
  const q = new URLSearchParams();
  if (params?.status) q.set("status", params.status);
  if (params?.from) q.set("from", params.from);
  if (params?.to) q.set("to", params.to);
  const qs = q.toString();
  return safeFetch<CustomerFeedback[]>(`/management/feedback${qs ? `?${qs}` : ""}`);
};

export const fetchManagerFeedbackDetail = async (id: number): Promise<CustomerFeedback> =>
  safeFetch<CustomerFeedback>(`/management/feedback/${id}`);

export const respondToFeedback = async (id: number, response: string): Promise<CustomerFeedback> =>
  safeFetch<CustomerFeedback>(`/management/feedback/${id}/respond`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ response }),
  });

export const archiveManagerFeedback = async (id: number): Promise<CustomerFeedback> =>
  safeFetch<CustomerFeedback>(`/management/feedback/${id}/archive`, { method: "PATCH" });

export const deleteManagerFeedback = async (id: number): Promise<{ success: boolean }> =>
  safeFetch<{ success: boolean }>(`/management/feedback/${id}`, { method: "DELETE" });

export const runFeedbackAnalysis = async (from?: string, to?: string, useAI?: boolean) =>
  safeFetch<FeedbackAnalysisResponse & { run_id: number; findings: FeedbackAnalysisFinding[] }>(
    "/management/feedback/analyze",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from: from || null, to: to || null, use_ai: useAI }),
    },
  );

export const fetchLatestFeedbackAnalysis = async (): Promise<FeedbackAnalysisResponse> =>
  safeFetch<FeedbackAnalysisResponse>("/management/feedback/analysis/latest");

export const updateFeedbackFindingStatus = async (
  id: number,
  status: "accepted" | "declined" | "pending",
): Promise<FeedbackAnalysisFinding> =>
  safeFetch<FeedbackAnalysisFinding>(`/management/feedback/analysis/findings/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  });

export const deleteFeedbackFinding = async (id: number): Promise<{ success: boolean }> =>
  safeFetch<{ success: boolean }>(`/management/feedback/analysis/findings/${id}`, { method: "DELETE" });

export const customerArchiveOrder = async (qr: string, orderId: number): Promise<Order> =>
  safeFetch<Order>(`/orders/${orderId}/customer-archive`, { method: "PATCH" }, qr);

export const fetchCustomerArchivedOrders = async (tableId: number, qr: string): Promise<Order[]> =>
  safeFetch<Order[]>(`/orders/customer-archived/${tableId}`, undefined, qr);

export const updateOrderStatus = async (qr: string, id: number, status: string) => {
  const data = await safeFetch<Order>(`/orders/${id}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  }, qr);
  return data && "id" in data ? data : null;
};

export const fetchMenuItems = async (qr: string): Promise<MenuItem[]> => {
  const data = await safeFetch<MenuItem[]>("/menu", undefined, qr);
  return data || [];
};

export const addOrderItem = async (
  qr: string,
  orderId: number,
  body: AddOrderItemPayload
): Promise<PaymentOrder | null> => {
  return await safeFetch(`/payments/${orderId}/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, qr);
};

// ── Generic API wrapper (used by the management dashboard) ────────────────────

/*
 * The api object provides a clean interface for the management dashboard's
 * many one-off fetch calls that do not need the role QR code appended.
 */
export const api = {
  get: (path: string) => safeFetch(path),
  post: (path: string, body?: ApiBody) => safeFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  }),
  patch: (path: string, body?: ApiBody) => safeFetch(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  }),
  put: (path: string, body?: ApiBody) => safeFetch(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  }),
  delete: (path: string) => safeFetch(path, { method: "DELETE" })
};

// ── Management API ────────────────────────────────────────────────────────────

export const fetchSettings = async () => safeFetch<ManagementSettings>("/management/settings");
export const updateSetting = async (key: string, value: unknown) =>
  safeFetch<ManagementSettings>(`/management/settings/${key}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ value })
  });

export const fetchEmployees = async (includeArchived = false) =>
  safeFetch<EmployeeRecord[]>(`/management/employees?include_archived=${includeArchived}`);

export const verifyEmployeeCredentials = async (employee_id: string, pin: string) =>
  safeFetch<{ success: boolean; employee: { id: string; name: string; department?: string; role?: string } }>("/management/employees/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ employee_id, pin })
  });
export const createEmployee = async (data: EmployeePayload) =>
  safeFetch<EmployeeRecord>("/management/employees", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
export const updateEmployee = async (id: number, data: EmployeePayload) =>
  safeFetch<EmployeeRecord>(`/management/employees/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });

export const fetchInventory = async () => safeFetch<InventoryItem[]>("/management/inventory");
export const createInventoryItem = async (data: InventoryPayload) =>
  safeFetch<InventoryItem>("/management/inventory", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
export const updateInventoryStock = async (id: number, data: InventoryPayload) =>
  safeFetch<InventoryItem>(`/management/inventory/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });

export const fetchRecipes = async () => safeFetch<Recipe[]>("/management/recipes");
export const updateRecipe = async (menuItemId: number, ingredients: RecipeIngredient[]) =>
  safeFetch<Recipe>(`/management/recipes/${menuItemId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ingredients })
  });

export const fetchLogs = async (category?: string, limit = 500) => {
  const params = new URLSearchParams();
  if (category) params.set("category", category);
  params.set("limit", String(limit));
  return safeFetch<LogEntry[]>(`/management/logs?${params.toString()}`);
};

export const fetchFinanceData = async (): Promise<FinanceData> => {
  return safeFetch<FinanceData>("/management/finance");
};
export const fetchFinanceObligationReminders = async (): Promise<{
  today: string;
  obligations: Pick<FinanceObligation, "id" | "name" | "amount_cents" | "due_date" | "reminder_days_before">[];
}> => safeFetch<{
  today: string;
  obligations: Pick<FinanceObligation, "id" | "name" | "amount_cents" | "due_date" | "reminder_days_before">[];
}>("/management/finance/obligation-reminders");
export type FinanceObligationPayload = Omit<
  FinanceObligation,
  "id" | "amount_cents" | "created_at" | "updated_at" | "completed_at" | "last_paid_date" | "last_paid_amount_cents" | "due_day"
> & { amount: number };
export const createFinanceObligation = async (data: FinanceObligationPayload) =>
  safeFetch<{ id: number }>("/management/finance/obligations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
export const updateFinanceObligation = async (id: number, data: Partial<FinanceObligationPayload>) =>
  safeFetch<{ success: boolean }>(`/management/finance/obligations/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
export const payFinanceObligation = async (id: number, amount: number) =>
  safeFetch<{ success: boolean; expense_id: number }>(`/management/finance/obligations/${id}/pay`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amount })
  });
export const createFinanceExpense = async (data: {
  expense_date: string;
  category: string;
  description: string;
  amount: number;
}) =>
  safeFetch<FinanceData["expenses"][number]>("/management/finance/expenses", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
export const deleteFinanceExpense = async (id: number) =>
  safeFetch<{ success: boolean }>(`/management/finance/expenses/${id}`, { method: "DELETE" });

export const fetchTables = async () => safeFetch<TableRecord[]>("/tables");
export const createTable = async (data: TablePayload) =>
  safeFetch<TableRecord>("/tables", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
export const updateTable = async (id: number, data: TablePayload) =>
  safeFetch<TableRecord>(`/tables/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
export const deleteTable = async (id: number) =>
  safeFetch<{ success?: boolean }>(`/tables/${id}`, { method: "DELETE" });

// ── Manager auth & profile ────────────────────────────────────────────────────

export const managerAuth = async (id: string, password: string): Promise<{ success: boolean; id?: string; name?: string; message?: string }> => {
  const res = await fetch(`${API_BASE}/management/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, password }),
    credentials: "include",
  });
  return res.json();
};

export const getManagerSession = async (): Promise<
  | { success: true; id: string; name: string }
  | { success: false }
> => safeFetch("/management/auth/session");

export const getPaymentCounterSession = async (): Promise<
  | { success: true; employee: { id: string; name: string; department?: string; role?: string } }
  | { success: false }
> => safeFetch<
  | { success: true; employee: { id: string; name: string; department?: string; role?: string } }
  | { success: false }
>("/management/employees/session");

export const logoutManager = async (): Promise<void> => {
  await safeFetch("/management/auth/logout", { method: "POST" });
};

export const logoutPaymentCounter = async (): Promise<void> => {
  await safeFetch("/management/employees/logout", { method: "POST" });
};

export const fetchManagerProfile = async (): Promise<{ id: string; name: string; email: string; phone: string }> =>
  safeFetch("/management/manager-profile");

export const updateManagerProfile = async (data: {
  name?: string; id?: string; password?: string; email?: string; phone?: string;
}): Promise<{ success: boolean; profile: ManagerProfile }> =>
  safeFetch("/management/manager-profile", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

export const sendPasswordResetEmail = async (email: string): Promise<{ success: boolean; message: string }> => {
  return safeFetch("/management/send-reset-email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
};

export const resetManagerPassword = async (
  token: string,
  newPassword: string,
): Promise<{ success: boolean; message: string }> =>
  safeFetch<{ success: boolean; message: string }>("/management/manager-profile/reset", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, newPassword }),
  });


// ── Database Backups ──────────────────────────────────────────────────────────

export interface BackupFile {
  filename: string;
  size: number;
  created_at: string;
}

export const fetchBackups = async (): Promise<BackupFile[]> =>
  safeFetch("/management/backups");

export const fetchCloudBackups = async (): Promise<BackupFile[]> =>
  safeFetch("/management/backups/cloud");

export const createBackup = async (filename: string, overwrite: boolean = false): Promise<{ success: boolean; message: string; filename: string }> =>
  safeFetch("/management/backups", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename, overwrite }),
  });

export const restoreBackup = async (filename: string): Promise<{ success: boolean; message: string }> =>
  safeFetch("/management/backups/restore", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename }),
  });

export const restoreCloudBackup = async (filename: string): Promise<{ success: boolean; message: string }> =>
  safeFetch("/management/backups/restore/cloud", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename }),
  });

export const restoreUploadedBackup = async (file: File): Promise<{ success: boolean; message: string }> => {
  const formData = new FormData();
  formData.append("file", file);
  const res = await fetch(`${API_BASE}/management/backups/restore/upload`, {
    method: "POST",
    credentials: "include",
    body: formData,
  });

  if (!res.ok) {
    let errorMessage = `API Error: ${res.status} ${res.statusText}`;
    try {
      errorMessage = getApiErrorMessage(await res.json()) || errorMessage;
    } catch {
      // ignore
    }
    const err = new Error(errorMessage) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  return (await res.json()) as { success: boolean; message: string };
};

export const fetchDataResetOptions = async (): Promise<{ options: { key: string; label: string; description: string }[]; confirmationSentence: string }> =>
  safeFetch("/management/data-reset/options");

export type DataCleanupDataset = {
  key: string;
  label: string;
  impact: string;
  dateFilter: boolean;
  filters: Record<string, string[]>;
};

export type DataCleanupRecord = {
  id: string;
  label: string;
  created_at: string | null;
  type: string;
  details: string;
};

export type DataCleanupFilters = Record<string, string | undefined>;

export const fetchDataCleanupDatasets = async (): Promise<{ datasets: DataCleanupDataset[] }> =>
  safeFetch("/management/data-cleanup/datasets");

export const fetchDataCleanupRecords = async (
  dataset: string,
  filters: DataCleanupFilters,
  page = 1,
  pageSize = 50
): Promise<{
  dataset: string;
  label: string;
  impact: string;
  filters: Record<string, string[]>;
  rows: DataCleanupRecord[];
  total: number;
  page: number;
  pageSize: number;
}> => {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  Object.entries(filters).forEach(([key, value]) => {
    if (value) params.set(key, value);
  });
  return safeFetch(`/management/data-cleanup/${encodeURIComponent(dataset)}/records?${params.toString()}`);
};

export const deleteDataCleanupRecords = async (body: {
  dataset: string;
  ids?: string[];
  filters?: DataCleanupFilters;
  allMatching?: boolean;
  excludedIds?: string[];
  expectedCount: number;
  confirmationText: string;
}): Promise<{ success: boolean; deleted: number; warnings: string[] }> =>
  safeFetch("/management/data-cleanup/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export const performDataReset = async (body: {
  category: string;
  confirmationSentence?: string;
  confirmationText?: string;
  managerPassword?: string;
}): Promise<{ success: boolean; message: string; warnings?: string[] }> =>
  safeFetch("/management/data-reset", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export const downloadBackup = async (filename: string): Promise<void> => {
  const res = await fetch(`${API_BASE}/management/backups/download?filename=${encodeURIComponent(filename)}`, {
    method: "GET",
    credentials: "include",
  });

  if (!res.ok) {
    let errorMessage = `API Error: ${res.status} ${res.statusText}`;
    try {
      errorMessage = getApiErrorMessage(await res.json()) || errorMessage;
    } catch {
      // ignore
    }
    const err = new Error(errorMessage) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

// ── System Updates ────────────────────────────────────────────────────────────

export interface VersionCheckResult {
  version: string;
  branch: string;
  current_commit: string;
  latest_commit: string;
  version_details: {
    major: number;
    minor: number;
    patch: number;
    build: number;
    beta: boolean;
  };
  needs_update: boolean;
  can_update: boolean;
  working_tree_clean: boolean;
  environment_files_unchanged: boolean;
  trusted_commit_signature: boolean;
  maintenance_preflight?: {
    eligible: boolean;
    active_order_count?: number;
    encrypted_backup_available?: boolean;
    reasons: string[];
  };
  reason: string;
}

export interface SystemUpdateOperationStatus {
  in_progress: boolean;
  phase: string;
  restart_required: boolean;
  target_commit: string | null;
}

export interface UpdateResult {
  success: boolean;
  message: string;
  commit?: string;
  backup?: {
    filename: string;
    verified: boolean;
    size: number;
    created_at: string;
  };
  restart_required?: boolean;
  restart_instructions?: string;
  logs?: string[];
}

export const checkSystemVersion = async (): Promise<VersionCheckResult> =>
  safeFetch<VersionCheckResult>("/management/system/check-version", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });

export const getSystemUpdateStatus = async (): Promise<SystemUpdateOperationStatus> =>
  safeFetch<SystemUpdateOperationStatus>("/management/system/update-status");

export const performSystemUpdate = async (targetCommit: string): Promise<UpdateResult> =>
  safeFetch<UpdateResult>("/management/system/update", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ targetCommit }),
  });

export const requestSystemShutdown = async (): Promise<{ success: boolean; message: string }> =>
  safeFetch<{ success: boolean; message: string }>("/management/system/shutdown", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });

export const requestSystemRestart = async (): Promise<{ success: boolean; message: string }> =>
  safeFetch<{ success: boolean; message: string }>("/management/system/restart", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });

// ── Global Modifier Library ───────────────────────────────────────────────────

export interface GlobalModifierOption {
  id: number;
  group_id: number;
  label: string;
  price_delta: number;
  sort_order: number;
}

export interface GlobalModifierAssignment {
  modifier_group_id: number;
  menu_item_id: number;
  default_option_id: number | null;
}

export interface GlobalModifierGroup {
  id: number;
  name: string;
  is_required: boolean;
  is_multi_select: boolean;
  default_option_id?: number | null;
  options: GlobalModifierOption[];
  /** Which items this group is currently assigned to */
  assignments: GlobalModifierAssignment[];
}

/** Fetch all global modifier groups (with options + item assignments). */
export const fetchAllModifierGroups = async (): Promise<GlobalModifierGroup[]> =>
  safeFetch<GlobalModifierGroup[]>("/management/modifier-groups");

/** Fetch modifiers assigned to a specific menu item. */
export const fetchItemModifiers = async (itemId: number): Promise<GlobalModifierGroup[]> =>
  safeFetch<GlobalModifierGroup[]>(`/management/menu-items/${itemId}/modifiers`);

/** Create a new global modifier group (not tied to any item). */
export const createGlobalModifierGroup = async (data: {
  name: string; is_required?: boolean; is_multi_select?: boolean;
}): Promise<GlobalModifierGroup> =>
  safeFetch<GlobalModifierGroup>("/management/modifier-groups", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

/** Rename / toggle required / toggle multi-select on a global group. */
export const updateGlobalModifierGroup = async (groupId: number, data: {
  name?: string; is_required?: boolean; is_multi_select?: boolean;
}): Promise<{ success: boolean }> =>
  safeFetch<{ success: boolean }>(`/management/modifier-groups/${groupId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

/** Delete a global modifier group (cascades to its options and all item assignments). */
export const deleteGlobalModifierGroup = async (groupId: number): Promise<{ success: boolean }> =>
  safeFetch<{ success: boolean }>(`/management/modifier-groups/${groupId}`, { method: "DELETE" });

/** Add an option to a global modifier group. */
export const createGlobalModifierOption = async (groupId: number, data: {
  label: string; price_delta?: number;
}): Promise<GlobalModifierOption> =>
  safeFetch<GlobalModifierOption>(`/management/modifier-groups/${groupId}/options`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

/** Edit a global modifier option's label or price delta. */
export const updateGlobalModifierOption = async (optionId: number, data: {
  label?: string; price_delta?: number;
}): Promise<{ success: boolean }> =>
  safeFetch<{ success: boolean }>(`/management/modifier-options/${optionId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

/** Delete a global modifier option. */
export const deleteGlobalModifierOption = async (optionId: number): Promise<{ success: boolean }> =>
  safeFetch<{ success: boolean }>(`/management/modifier-options/${optionId}`, { method: "DELETE" });

/** Assign (tag) a global modifier group to a menu item. */
export const assignModifierToItem = async (itemId: number, groupId: number): Promise<{ success: boolean }> =>
  safeFetch<{ success: boolean }>(`/management/menu-items/${itemId}/modifiers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ groupId }),
  });

/** Remove a modifier group tag from one item (global group is kept). */
export const unassignModifierFromItem = async (itemId: number, groupId: number): Promise<{ success: boolean }> =>
  safeFetch<{ success: boolean }>(`/management/menu-items/${itemId}/modifiers/${groupId}`, { method: "DELETE" });

/** Set (or clear) the default option for a modifier group on a specific item. */
export const setModifierDefault = async (itemId: number, groupId: number, optionId: number | null): Promise<{ success: boolean }> =>
  safeFetch<{ success: boolean }>(`/management/menu-items/${itemId}/modifiers/${groupId}/default`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ optionId }),
  });

