/*
 * CustomerView.tsx — The primary guest interface for the garden cafe.
 *
 * I built this component to be the heartbeat of the customer experience.
 * It handles the full journey from arriving (table detection) and browsing
 * the menu to placing orders and tracking them in real-time.
 *
 * High-level architecture:
 *
 *   1. State & Persistence: I use a mix of local state for the UI and
 *      sessionStorage for the cart and order history. This ensures that
 *      if a guest accidentally refreshes the page or their phone locks,
 *      their cart and tracking status are preserved.
 *
 *   2. Role Detection: The component relies on the qrCode prop to identify
 *      which table the customer is sitting at. It fetches the table info
 *      on mount to personalize the "Welcome" message.
 *
 *   3. Real-time Updates: I integrated the useWebSocket hook to listen for
 *      ORDER_STATUS_UPDATE and ITEM_STATUS_UPDATE events. This means when
 *      the kitchen starts cooking or finishes a dish, the guest's progress
 *      tracker updates instantly without them needing to refresh.
 *
 *   4. Order Confirmation: To prevent accidental orders, I implemented a
 *      two-phase system. When "Send Order" is tapped, a circular countdown
 *      starts. The guest has 5 seconds to cancel before the order is
 *      atomically sent to the backend.
 *
 *   5. Receipt UI: The order tracking uses a "zig-zag" receipt design with
 *      SVG-masked perforations to give it a physical feel that matches
 *      the garden's rustic aesthetic.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Sparkles, Leaf, Star, Plus, Minus, ShoppingCart, Check, Flame, X,
  Search, Home, UtensilsCrossed, Receipt, ArrowRight, Soup, Coffee, Salad, IceCream2, ChevronRight, Bell, Smile, MessageSquare
} from "lucide-react";
import { CustomerFeedbackPanel } from "./customer/CustomerFeedbackPanel";
import { formatTimestampTime12Hour } from "@/lib/timeFormat";
import { parseDbTimestamp } from "@/lib/parseDbTimestamp";
import { formatMYR as formatRM } from "@/lib/currency";
import { PetalButton } from "./PetalButton";
import { DragonflyMark } from "./GardenAtmosphere";
import { WingedAccent } from "./WingedAccent";
import { MenuItemSkeleton } from "@/components/ui/LoadingSkeletons";
import bpDragonflyGardenLogo from "@/assets/bp-dragonfly-garden-logo.webp";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  fetchMenu,
  fetchTable,
  fetchPublicSettings,
  fetchCategories,
  placeOrder,
  requestLargeOrderApproval,
  refreshOrder,
  fetchActiveOrdersForTable,
  customerArchiveOrder,
  fetchCustomerArchivedOrders,
  fetchRecommendations,
  callStaff,
  fetchPublicPatterns,
  fetchMyFeedback,
  type MenuItem,
  type Order,
  type Recommendation,
  type Category,
  type Pattern,
  type CustomerFeedback,
} from "@/lib/api";
import { useWebSocket } from "@/lib/useWebSocket";
import { safeConsoleError } from "@/lib/safeConsole";
import { SettingsModal } from "./SettingsModal";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { classifyStartupFailure, reportCustomerStartup } from "@/lib/startupDiagnostics";
import { createHelpSection, HelpModal, type HelpSection } from "./HelpModal";
import {
  CUSTOMER_FEATURED_SECTIONS_SETTING_KEY,
  normalizeCustomerFeaturedSections,
  selectCustomerFeaturedItems,
} from "@/lib/customerFeaturedSections";

const CUSTOMER_BOOTSTRAP_TIMEOUT_MS = 10000;
const CUSTOMER_MAX_ITEM_QUANTITY = 1000;
const NORMAL_MAX_ITEM_QUANTITY = 99;
type MenuSort = "default" | "name-asc" | "name-desc";
type OrderDateSort = "newest" | "oldest";

const sortOrdersByCreationDate = (list: Order[], direction: OrderDateSort): Order[] =>
  [...list].sort((a, b) => {
    const aTime = parseDbTimestamp(a.created_at)?.getTime();
    const bTime = parseDbTimestamp(b.created_at)?.getTime();
    if (aTime === undefined) return bTime === undefined ? 0 : 1;
    if (bTime === undefined) return -1;
    return direction === "oldest" ? aTime - bTime : bTime - aTime;
  });

const sortMenuItems = (list: MenuItem[], direction: MenuSort, locale: string): MenuItem[] => {
  if (direction === "default") return list;
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  return [...list].sort((a, b) => {
    const result = collator.compare(a.name, b.name);
    return direction === "name-asc" ? result : -result;
  });
};

const getApiErrorCode = (error: unknown) => {
  if (!error || typeof error !== "object" || !("body" in error)) return null;
  const body = error.body;
  if (!body || typeof body !== "object" || !("code" in body)) return null;
  return typeof body.code === "string" ? body.code : null;
};

const SoldOutStamp = ({ label }: { label: string }) => (
  <div role="img" aria-label={label} className="sold-out-stamp pointer-events-none absolute inset-0 z-30 grid place-items-center overflow-hidden rounded-[inherit]">
    <img src="/sold-out-stamp.png" alt="" className="h-auto w-[87.5%] max-w-[12.5rem] object-contain" />
  </div>
);

const getMenuItemPrice = (item: MenuItem | Recommendation) => {
  if (item && item.is_promo && item.promo_affects_price && item.promo_discount_percent) {
    const factor = (100 - item.promo_discount_percent) / 100;
    return item.price * factor;
  }
  return item.price;
};

const ORDER_STAGES = ["queue", "preparing", "ready"] as const;
const STAGE_LABEL: Record<string, string> = { queue: "customer.received", preparing: "customer.cooking", ready: "customer.ready" };
const orderStageIndex = (status: string) => ORDER_STAGES.findIndex((stage) => stage === status);
const TABS = ["home", "menu", "orders", "feedback"] as const;
type CustomerTab = typeof TABS[number];
const TAB_ORDER: Record<CustomerTab, number> = { home: 0, menu: 1, feedback: 2, orders: 3 };

type Notify = (kind: "success" | "error", text: string) => void;

interface Props { qrCode: string; tableStorageKey: string; notify: Notify; }

const migrateCustomerStorage = (fromKey: string, toKey: string) => {
  if (!fromKey || fromKey === toKey) return;
  for (const prefix of [
    "dfg_cart_",
    "dfg_history_",
    "dfg_celebrated_",
    "dfg_tab_",
    "dfg_archived_",
    "dfg_show_archived_",
    "dfg_feedback_refs_",
  ]) {
    const from = `${prefix}${fromKey}`;
    const to = `${prefix}${toKey}`;
    if (sessionStorage.getItem(from) !== null && sessionStorage.getItem(to) === null) {
      sessionStorage.setItem(to, sessionStorage.getItem(from) || "");
    }
  }
  const from = `dfg_seen_feedback_replies_${fromKey}`;
  const to = `dfg_seen_feedback_replies_${toKey}`;
  if (localStorage.getItem(from) !== null && localStorage.getItem(to) === null) {
    localStorage.setItem(to, localStorage.getItem(from) || "");
  }
};

type SelectedOption = { groupId: number; groupName: string; optionId: number; optionLabel: string; priceDelta: number; };
type CartLine = {
  cartKey: string;    // unique key = itemId + sorted optionIds so same item with diff options = diff lines
  id: number;
  name: string;
  price: number;      // effective price = base + sum(priceDelta)
  quantity: number;
  notes: string;
  selectedOptions: SelectedOption[];
};
type CartSource = MenuItem | Recommendation;
type OrderWithVat = Order & { total_with_vat?: number | string | null };
type DisplayOption = { option?: string; delta?: number };

const isDisplayOption = (value: unknown): value is DisplayOption =>
  typeof value === "object" && value !== null &&
  (!("option" in value) || typeof value.option === "string") &&
  (!("delta" in value) || typeof value.delta === "number");

const parseDisplayOptions = (json: string): DisplayOption[] => {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter(isDisplayOption) : [];
  } catch {
    return [];
  }
};


// Map category names to friendly icons (Grab-style)
const CAT_ICON: Record<string, typeof Soup> = {
  All: UtensilsCrossed,
  Mains: Soup,
  "Small Bites": Salad,
  "Enzyme Drinks": IceCream2,
  Beverages: Coffee,
};

export const CustomerView = ({ qrCode, tableStorageKey, notify }: Props) => {
  const { t, i18n } = useTranslation();
  const translateRef = useRef(t);
  translateRef.current = t;
  const [customerStorageKey, setCustomerStorageKey] = useState(tableStorageKey || qrCode);
  const customerStorageKeyRef = useRef(customerStorageKey);
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [patterns, setPatterns] = useState<Pattern[]>([]);
  const [category, setCategory] = useState("All");
  const [query, setQuery] = useState("");
  const [menuSort, setMenuSort] = useState<MenuSort>("default");
  const [orderDateSort, setOrderDateSort] = useState<OrderDateSort>("newest");
  const [cart, setCart] = useState<CartLine[]>(() => {
    try { return JSON.parse(sessionStorage.getItem(`dfg_cart_${customerStorageKey}`) || '[]'); }
    catch { return []; }
  });
  const [tableInfo, setTableInfo] = useState<{ id: number; table_number: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [menuLoadFailed, setMenuLoadFailed] = useState(false);
  const [tableLoadFailed, setTableLoadFailed] = useState(false);
  const [connectionRefreshVersion, setConnectionRefreshVersion] = useState(0);
  const [startupRetryVersion, setStartupRetryVersion] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [pendingApprovalRequestId, setPendingApprovalRequestId] = useState<number | null>(null);
  // Active orders (in queue / preparing / ready-but-not-yet-viewed-and-cleared)
  const [orders, setOrders] = useState<Order[]>([]);
  // Compact history of completed orders the user has acknowledged
  const [history, setHistory] = useState<Order[]>(() => {
    try { return JSON.parse(sessionStorage.getItem(`dfg_history_${customerStorageKey}`) || '[]'); }
    catch { return []; }
  });
  // Per-order: which stage was last "live" — used to trigger stage-confirm pop
  const prevStageRef = useRef<Record<number, string>>({});
  // Per-order: has the user already seen the celebration for the ready state?
  const [celebratedIds, setCelebratedIds] = useState<Set<number>>(() => {
    try { return new Set<number>(JSON.parse(sessionStorage.getItem(`dfg_celebrated_${customerStorageKey}`) || '[]')); }
    catch { return new Set(); }
  });
  const [cartOpen, setCartOpen] = useState(false);
  const [tab, setTab] = useState<CustomerTab>(() => {
    try {
      const s = sessionStorage.getItem(`dfg_tab_${customerStorageKey}`);
      return TABS.includes(s as CustomerTab) ? s as CustomerTab : "home";
    } catch { return "home"; }
  });
  // Direction of the last tab change — for swoosh-in animation (nav clicks only)
  const [tabDir, setTabDir] = useState<"right" | "left">("right");
  const [swoosh, setSwoosh] = useState<"right" | "left" | null>(null);
  const tabRef = useRef<CustomerTab>(tab);
  tabRef.current = tab;
  /** Blocks scroll-spy from overriding tab during explicit Menu navigation (e.g. from Orders). */
  const scrollSyncSuppressedRef = useRef(false);

  const heroRef = useRef<HTMLDivElement | null>(null);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const confirmIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pendingCartRef = useRef<CartLine[] | null>(null); // ref-backed copy of pendingCart — avoids stale closure
  const hasLoadedCustomerDataRef = useRef(false);
  const startupAttemptRef = useRef(0);

  // ── Confirmation countdown (5 s before order actually sent) ────────────
  const [pendingCart, setPendingCart] = useState<CartLine[] | null>(null);
  const [confirmCountdown, setConfirmCountdown] = useState(5);
  const [submitCooldown, setSubmitCooldown] = useState(false);
  const [showDuplicateWarning, setShowDuplicateWarning] = useState(false);
  
  // ── Upselling ───────────────────────────────────────────────────────────
  const [recommendations, setRecommendations] = useState<Recommendation[]>([]);
  const [recsLoading, setRecsLoading] = useState(false);
  // ── Archive countdown (20 s after ready order is seen) ──────────────────
  const [archiveCountdowns, setArchiveCountdowns] = useState<Record<number, number>>({});
  const [keptOrderIds, setKeptOrderIds] = useState<Set<number>>(new Set());
  const [archivedOrders, setArchivedOrders] = useState<Order[]>(() => {
    try { return JSON.parse(sessionStorage.getItem(`dfg_archived_${customerStorageKey}`) || '[]'); }
    catch { return []; }
  });
  const [showArchived, setShowArchived] = useState(() => {
    try { return sessionStorage.getItem(`dfg_show_archived_${customerStorageKey}`) === 'true'; }
    catch { return false; }
  });
  const [headerCollapsed, setHeaderCollapsed] = useState(false);

  // ── Option selection bottom sheet ───────────────────────────────────────
  const [optionSheetItem, setOptionSheetItem] = useState<CartSource | null>(null);
  // Tracks pending selections while sheet is open: groupId → Set of optionIds
  const [pendingSelections, setPendingSelections] = useState<Record<number, Set<number>>>({});
  const [selectedMenuItem, setSelectedMenuItem] = useState<MenuItem | null>(null);


  // Tax settings from backend
  const [taxSettings, setTaxSettings] = useState({ sstEnabled: true, sstRate: 0.06, scEnabled: true, scRate: 0.10 });
  const [customerFeaturedSectionsSetting, setCustomerFeaturedSectionsSetting] = useState<unknown>();

  // Categories fetched from API (ordered by display_order)
  const [categoriesFromApi, setCategoriesFromApi] = useState<Category[]>([]);

  // Feedback responses tracking
  const [feedbackList, setFeedbackList] = useState<CustomerFeedback[]>([]);
  const [loadingFeedback, setLoadingFeedback] = useState(true);
  const [seenFeedbackReplies, setSeenFeedbackReplies] = useState<number[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(`dfg_seen_feedback_replies_${customerStorageKey}`) || "[]");
    } catch {
      return [];
    }
  });

  const loadFeedbackList = useCallback(async (storageKey = customerStorageKey) => {
    try {
      const refsStr = sessionStorage.getItem(`dfg_feedback_refs_${storageKey}`);
      const refs = refsStr ? JSON.parse(refsStr) : [];
      if (!refs.length) {
        setFeedbackList([]);
        setLoadingFeedback(false);
        return;
      }
      const list = await fetchMyFeedback(qrCode, refs);
      sessionStorage.setItem(
        `dfg_feedback_refs_${storageKey}`,
        JSON.stringify(refs.map((ref: { id: number }) => ({ id: ref.id }))),
      );
      setFeedbackList(list);
    } catch (e) {
      safeConsoleError("Failed to load feedback replies", e);
      setFeedbackList([]);
    } finally {
      setLoadingFeedback(false);
    }
  }, [qrCode, customerStorageKey]);
  const loadFeedbackListRef = useRef(loadFeedbackList);
  loadFeedbackListRef.current = loadFeedbackList;

  const hasUnseenFeedbackResponse = useMemo(() => {
    return feedbackList.some(
      (fb) => fb.manager_response && !seenFeedbackReplies.includes(fb.id)
    );
  }, [feedbackList, seenFeedbackReplies]);

  useEffect(() => {
    sessionStorage.setItem(`dfg_archived_${customerStorageKey}`, JSON.stringify(archivedOrders));
  }, [archivedOrders, customerStorageKey]);
  useEffect(() => {
    sessionStorage.setItem(`dfg_show_archived_${customerStorageKey}`, String(showArchived));
  }, [showArchived, customerStorageKey]);

  // Dismiss search when tapping outside the search bar / results (not on scroll — that cleared the query while typing)
  useEffect(() => {
    if (!query.trim()) return;
    const dismiss = (e: Event) => {
      const el = searchWrapRef.current;
      if (el && e.target instanceof Node && !el.contains(e.target)) {
        setQuery("");
      }
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [query]);

  // Load recommendations when cart opens or changes
  useEffect(() => {
    if (!cartOpen || cart.length === 0) return;
    
    let alive = true;
    const fetchRecs = async () => {
      setRecsLoading(true);
      try {
        const cartIds = cart.map(c => c.id);
        const recs = await fetchRecommendations(cartIds);
        if (alive) setRecommendations(recs);
      } catch (err) {
        // gracefully ignore failure
      } finally {
        if (alive) setRecsLoading(false);
      }
    };
    
    fetchRecs();
    return () => { alive = false; };
  }, [cartOpen, cart, qrCode]);

  // Mark manager responses as seen when the user visits the feedback tab
  useEffect(() => {
    if (tab === "feedback" && feedbackList.length > 0) {
      const respondedIds = feedbackList
        .filter((fb) => fb.manager_response)
        .map((fb) => fb.id);
      
      const newSeenIds = respondedIds.filter(id => !seenFeedbackReplies.includes(id));
      if (newSeenIds.length > 0) {
        const updated = [...seenFeedbackReplies, ...newSeenIds];
        setSeenFeedbackReplies(updated);
        localStorage.setItem(`dfg_seen_feedback_replies_${customerStorageKey}`, JSON.stringify(updated));
      }
    }
  }, [tab, feedbackList, customerStorageKey, seenFeedbackReplies]);

  // Show the menu as soon as its data arrives; table and display extras load independently.
  useEffect(() => {
    let alive = true;
    const startedAt = performance.now();
    const attempt = Math.min(10, startupAttemptRef.current + 1);
    startupAttemptRef.current = attempt;
    if (!hasLoadedCustomerDataRef.current) setLoading(true);
    setMenuLoadFailed(false);
    setTableLoadFailed(false);

    const loadDisplayExtras = () => {
      void fetchPublicSettings()
        .then((settings) => {
          if (!alive) return;
          const sstEnabled = settings?.sst_enabled !== false && settings?.sst_enabled !== 'false';
          const scEnabled = settings?.service_charge_enabled !== false && settings?.service_charge_enabled !== 'false';
          const sstRate = sstEnabled ? parseFloat(String(settings?.sst_rate ?? 0.06)) : 0;
          const scRate = scEnabled ? parseFloat(String(settings?.service_charge_rate ?? 0.10)) : 0;
          setTaxSettings({ sstEnabled, sstRate, scEnabled, scRate });
          setCustomerFeaturedSectionsSetting(settings?.[CUSTOMER_FEATURED_SECTIONS_SETTING_KEY]);
        })
        .catch((error) => safeConsoleError("Failed to load customer tax settings", error));

      void fetchCategories()
        .then((categories) => {
          if (alive) setCategoriesFromApi([...categories].sort((a, b) => a.display_order - b.display_order));
        })
        .catch((error) => safeConsoleError("Failed to load customer menu categories", error));

      void fetchPublicPatterns()
        .then((loadedPatterns) => {
          if (alive) setPatterns(loadedPatterns || []);
        })
        .catch((error) => safeConsoleError("Failed to load customer menu patterns", error));
    };

    void fetchMenu(true, CUSTOMER_BOOTSTRAP_TIMEOUT_MS)
      .then((items) => {
        if (!alive) return;
        reportCustomerStartup({
          stage: "menu",
          result: "success",
          duration_ms: performance.now() - startedAt,
          attempt,
        });
        setMenu(items);
        setMenuLoadFailed(false);
        hasLoadedCustomerDataRef.current = true;
        loadDisplayExtras();
      })
      .catch((error) => {
        if (!alive) return;
        reportCustomerStartup({
          stage: "menu",
          result: "failure",
          failure_kind: classifyStartupFailure(error),
          duration_ms: performance.now() - startedAt,
          attempt,
        });
        safeConsoleError("Failed to load customer menu", error);
        if (!hasLoadedCustomerDataRef.current) setMenuLoadFailed(true);
        notify("error", translateRef.current("customer.failedLoadMenu"));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    void fetchTable(qrCode, CUSTOMER_BOOTSTRAP_TIMEOUT_MS)
      .then((table) => {
        if (!alive) return;
        reportCustomerStartup({
          stage: "table",
          result: "success",
          duration_ms: performance.now() - startedAt,
          attempt,
        });
        setTableLoadFailed(false);
        const stableStorageKey = `table-${table.id}`;
        if (customerStorageKeyRef.current !== stableStorageKey) {
          migrateCustomerStorage(customerStorageKeyRef.current, stableStorageKey);
          customerStorageKeyRef.current = stableStorageKey;
          setCustomerStorageKey(stableStorageKey);
        }
        const currentUrl = new URL(window.location.href);
        if (currentUrl.searchParams.has("qr") || currentUrl.searchParams.has("qr_code")) {
          currentUrl.searchParams.delete("qr");
          currentUrl.searchParams.delete("qr_code");
          currentUrl.searchParams.set("view", "customer");
          currentUrl.searchParams.set("table", String(table.id));
          window.history.replaceState(window.history.state, "", `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`);
        }
        setTableInfo(table);
        void fetchActiveOrdersForTable(table.id, qrCode)
          .then((active) => {
            if (!alive) return;
            setOrders(active);
            active.forEach((order) => { prevStageRef.current[order.id] = order.status; });
          })
          .catch((error) => safeConsoleError("Failed to refresh active customer orders", error));
        if (alive) void loadFeedbackListRef.current(stableStorageKey);
      })
      .catch((error) => {
        if (!alive) return;
        reportCustomerStartup({
          stage: "table",
          result: "failure",
          failure_kind: classifyStartupFailure(error),
          duration_ms: performance.now() - startedAt,
          attempt,
        });
        setTableLoadFailed(true);
        safeConsoleError("Failed to load customer table", error);
        notify("error", translateRef.current("customer.failedLoadTable"));
      });

    return () => { alive = false; };
  }, [notify, qrCode, connectionRefreshVersion, startupRetryVersion]);

  // Persist cart / history / celebratedIds to sessionStorage
  useEffect(() => { sessionStorage.setItem(`dfg_cart_${customerStorageKey}`, JSON.stringify(cart)); }, [cart, customerStorageKey]);
  useEffect(() => { sessionStorage.setItem(`dfg_history_${customerStorageKey}`, JSON.stringify(history)); }, [history, customerStorageKey]);
  useEffect(() => { sessionStorage.setItem(`dfg_celebrated_${customerStorageKey}`, JSON.stringify([...celebratedIds])); }, [celebratedIds, customerStorageKey]);

  // Real-time WebSocket listener for order updates
  // ITEM_STATUS_UPDATE fires when kitchen advances an individual item (queue→preparing→ready)
  // ORDER_STATUS_UPDATE fires when the whole order status changes (e.g. direct status patch)
  useWebSocket([
    "ORDER_STATUS_UPDATE",
    "ITEM_STATUS_UPDATE",
    "FEEDBACK_RESPONSE",
    "NEW_ORDER",
    "ORDER_APPROVAL_RESOLVED",
    "MENU_UPDATE",
    "SETTINGS_UPDATE",
    "TABLE_UPDATE",
    "DATA_REFRESH",
    "CONNECTION_RESTORED",
  ], (event) => {
    if (event.type === "CONNECTION_RESTORED" || event.type === "DATA_REFRESH") {
      setConnectionRefreshVersion((version) => version + 1);
      return;
    }
    if (event.type === "FEEDBACK_RESPONSE") {
      void loadFeedbackList();
      return;
    }
    if (event.type === "MENU_UPDATE") {
      void Promise.all([fetchMenu(true), fetchCategories(), fetchPublicPatterns()])
        .then(([menu, categories, patterns]) => {
          setMenu(menu);
          setCategoriesFromApi(categories.sort((a, b) => a.display_order - b.display_order));
          setPatterns(patterns || []);
        })
        .catch((error) => safeConsoleError("Failed to refresh customer menu after an update", error));
      return;
    }
    if (event.type === "SETTINGS_UPDATE") {
      void fetchPublicSettings()
        .then((settings) => {
          const sstEnabled = settings?.sst_enabled !== false && settings?.sst_enabled !== "false";
          const scEnabled = settings?.service_charge_enabled !== false && settings?.service_charge_enabled !== "false";
          const sstRate = sstEnabled ? parseFloat(String(settings?.sst_rate ?? 0.06)) : 0;
          const scRate = scEnabled ? parseFloat(String(settings?.service_charge_rate ?? 0.10)) : 0;
          setTaxSettings({ sstEnabled, sstRate, scEnabled, scRate });
          setCustomerFeaturedSectionsSetting(settings?.[CUSTOMER_FEATURED_SECTIONS_SETTING_KEY]);
        })
        .catch((error) => safeConsoleError("Failed to refresh customer settings after an update", error));
      return;
    }
    if (event.type === "TABLE_UPDATE") {
      void fetchTable(qrCode)
        .then(setTableInfo)
        .catch((error) => safeConsoleError("Failed to refresh customer table after an update", error));
      return;
    }
    if (event.type === "NEW_ORDER") {
      const newOrder = event.payload as Order | null;
      if (
        !newOrder?.id ||
        (tableInfo && newOrder.table_id != null && Number(newOrder.table_id) !== tableInfo.id)
      ) return;
      if (pendingApprovalRequestId !== null) {
        setPendingApprovalRequestId(null);
        setCart([]);
      }
      setOrders((current) => {
        if (current.some((order) => order.id === newOrder.id)) {
          return current.map((order) => order.id === newOrder.id ? newOrder : order);
        }
        return [newOrder, ...current];
      });
      return;
    }
    if (event.type === "ORDER_APPROVAL_RESOLVED") {
      const request = event.payload as { id?: number; table_id?: number; status?: string } | null;
      if (
        !request ||
        request.status !== "rejected" ||
        !tableInfo ||
        Number(request.table_id) !== tableInfo.id ||
        request.id !== pendingApprovalRequestId
      ) return;
      setPendingApprovalRequestId(null);
      notify("error", t("customer.largeOrderDeclined", "Staff declined the exceptional order request. You can revise your cart and try again."));
      return;
    }

    const updatedOrder = event.payload as Order | null;
    if (!updatedOrder?.id) return;
    
    setOrders((cur) => {
      // If the backend marked it as archived (e.g., fully paid), remove from active orders
      if (updatedOrder.customer_archived_at) {
        if (cur.some(o => o.id === updatedOrder.id)) {
          setArchivedOrders(prev => {
            if (prev.some(a => a.id === updatedOrder.id)) return prev;
            return [updatedOrder, ...prev];
          });
        }
        return cur.filter(o => o.id !== updatedOrder.id);
      }
      
      // Only update if this order belongs to our current active session
      if (cur.some(o => o.id === updatedOrder.id)) {
        return cur.map((o) => o.id === updatedOrder.id ? updatedOrder : o);
      }
      return cur;
    });
  }, "customer_waiter");

  const switchTab = useCallback((next: CustomerTab, animate = true) => {
    const prev = tabRef.current;
    if (prev === next) return;
    const dir = TAB_ORDER[next] >= TAB_ORDER[prev] ? "right" : "left";
    setTabDir(dir);
    setTab(next);
    tabRef.current = next;
    sessionStorage.setItem(`dfg_tab_${customerStorageKey}`, next);
    if (animate) {
      setSwoosh(dir);
      window.setTimeout(() => setSwoosh(null), 450);
    }
  }, [customerStorageKey]);

  // Keep sidebar tab in sync with scroll position (home + menu share one scroll area)
  useEffect(() => {
    if (tab === "orders" || tab === "feedback") return;

    const scrollEl = document.getElementById("main-scroll");
    if (!scrollEl) return;

    const syncTabFromScroll = () => {
      if (tabRef.current === "orders" || tabRef.current === "feedback" || scrollSyncSuppressedRef.current) return;

      const menuEl = document.getElementById("menu-anchor");
      if (!menuEl) return;

      const viewportTop = scrollEl.getBoundingClientRect().top;
      const menuTop = menuEl.getBoundingClientRect().top;
      const threshold = viewportTop + scrollEl.clientHeight * 0.32;
      const nextTab: CustomerTab = menuTop <= threshold ? "menu" : "home";
      switchTab(nextTab, false);
    };

    scrollEl.addEventListener("scroll", syncTabFromScroll, { passive: true });
    syncTabFromScroll();
    return () => scrollEl.removeEventListener("scroll", syncTabFromScroll);
  }, [customerStorageKey, switchTab, tab]);

  // Subtle parallax on hero — translate only, never fade out (full opacity always)
  useEffect(() => {
    const onScroll = () => {
      if (!heroRef.current) return;
      const el = document.getElementById("main-scroll");
      const y = Math.min(el?.scrollTop ?? 0, 280);
      heroRef.current.style.setProperty("--py", `${y * 0.25}px`);
    };
    const el = document.getElementById("main-scroll");
    el?.addEventListener("scroll", onScroll, { passive: true });
    return () => el?.removeEventListener("scroll", onScroll);
  }, []);

  // Compact sticky header after scrolling past the crest
  useEffect(() => {
    const el = document.getElementById("main-scroll");
    if (!el) return;
    const collapseAt = 40;
    const expandAt = 24;
    const minimumScrollRange = 80;
    const onScroll = () => {
      const maxScrollTop = el.scrollHeight - el.clientHeight;
      setHeaderCollapsed((collapsed) => {
        if (collapsed) return el.scrollTop > expandAt;
        return maxScrollTop > minimumScrollRange && el.scrollTop > collapseAt;
      });
    };
    onScroll();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  const tableGreeting = useMemo(() => {
    if (!tableInfo) {
      return { line: t("customer.toTheGarden") };
    }
    if (/(takeaway|counter|to[- ]?go)/i.test(tableInfo.table_number)) {
      return {
        line: (
          <>
            {t("customer.placing")}{" "}
            <span className="text-primary italic">{t("customer.takeawayOrder")}</span>
          </>
        ),
      };
    }
    const num = tableInfo.table_number.replace(/^table-?/i, "").trim();
    return {
      line: (
        <>
          {t("customer.atTable")}{" "}
          <span className="text-primary italic">{num}</span>
        </>
      ),
    };
  }, [tableInfo, t]);

  // Categories for the sidebar: from API (already ordered), fallback to deriving from menu
  const categories = useMemo(() => {
    if (categoriesFromApi.length > 0) {
      // Only include categories that actually have visible items
      const namesWithItems = new Set(menu.map(i => i.category_name));
      return ["All", ...categoriesFromApi.filter(c => namesWithItems.has(c.name)).map(c => c.name)];
    }
    return ["All", ...Array.from(new Set(menu.map(i => i.category_name)))];
  }, [menu, categoriesFromApi]);

  const categoryLabel = (name: string) => {
    const keys: Record<string, string> = {
      All: "customer.catAll",
      Mains: "customer.catMains",
      "Small Bites": "customer.catSmallBites",
      "Enzyme Drinks": "customer.catEnzymeDrinks",
      Beverages: "customer.catBeverages",
      "Pre-Order Specials": "customer.catPreOrderSpecials",
      "Herbal Tea": "customer.catHerbalTea",
    };
    return keys[name] ? t(keys[name]) : name;
  };
  const filtered = useMemo(() => {
    let list = category === "All" ? menu : menu.filter((i) => i.category_name === category);
    if (query.trim()) {
      const q = query.toLowerCase();
      list = list.filter((i) => i.name.toLowerCase().includes(q) || i.description.toLowerCase().includes(q));
    }
    return sortMenuItems(list, menuSort, i18n.language);
  }, [menu, category, query, menuSort, i18n.language]);
  const sortedOrders = useMemo(() => sortOrdersByCreationDate(orders, orderDateSort), [orders, orderDateSort]);
  const sortedArchivedOrders = useMemo(
    () => sortOrdersByCreationDate(archivedOrders, orderDateSort),
    [archivedOrders, orderDateSort],
  );
  const sortedHistory = useMemo(() => sortOrdersByCreationDate(history, orderDateSort), [history, orderDateSort]);
  const soldOutMenuItemIds = useMemo(
    () => new Set(menu.filter((menuItem) => menuItem.is_sold_out).map((menuItem) => menuItem.id)),
    [menu],
  );
  const isItemSoldOut = (item: { id: number; is_sold_out?: boolean }) =>
    item.is_sold_out === true || soldOutMenuItemIds.has(item.id);
  const customerFeaturedSections = useMemo(
    () => normalizeCustomerFeaturedSections(customerFeaturedSectionsSetting, menu),
    [customerFeaturedSectionsSetting, menu],
  );
  const spotlights = useMemo(
    () => selectCustomerFeaturedItems(menu, customerFeaturedSections.chef_favorites),
    [menu, customerFeaturedSections],
  );
  const promos = useMemo(
    () => selectCustomerFeaturedItems(menu, customerFeaturedSections.hot_deals),
    [menu, customerFeaturedSections],
  );
  const recommended = useMemo(
    () => selectCustomerFeaturedItems(menu, customerFeaturedSections.recommended),
    [menu, customerFeaturedSections],
  );
  const cartCount = cart.reduce((n, c) => n + c.quantity, 0);
  const total = cart.reduce((s, c) => s + c.price * c.quantity, 0);
  const cartQuantitiesByItemId = useMemo(() => {
    const quantities = new Map<number, number>();
    for (const line of cart) {
      quantities.set(line.id, (quantities.get(line.id) ?? 0) + line.quantity);
    }
    return quantities;
  }, [cart]);
  const getCartQuantity = (itemId: number) => cartQuantitiesByItemId.get(itemId) ?? 0;
  const renderCartQuantityBadge = (itemId: number) => {
    const quantity = getCartQuantity(itemId);
    return quantity > 0 ? (
      <span
        role="status"
        aria-label={`${quantity} in cart`}
        className="absolute right-2 top-2 z-30 grid h-7 min-w-7 place-items-center rounded-full bg-primary px-2 text-xs font-extrabold text-primary-foreground shadow-lg ring-2 ring-card"
      >
        {quantity}
      </span>
    ) : null;
  };
  const selectedMenuItemCartCount = selectedMenuItem ? getCartQuantity(selectedMenuItem.id) : 0;

  // Build a cartKey from item id + sorted selected option ids
  const buildCartKey = (itemId: number, opts: SelectedOption[]) =>
    [itemId, ...opts.map(o => o.optionId).sort()].join("-");

  const addToCart = (item: CartSource, selectedOptions: SelectedOption[] = []) => {
    if (pendingApprovalRequestId !== null) {
      notify("error", t("customer.waitingStaffApproval", "Please wait for staff to review the current order request."));
      return;
    }
    if (isItemSoldOut(item)) return;
    const basePrice = getMenuItemPrice(item);
    const effectivePrice = basePrice + selectedOptions.reduce((s, o) => s + o.priceDelta, 0);
    const cartKey = buildCartKey(item.id, selectedOptions);
    const existing = cart.find((line) => line.cartKey === cartKey);
    if (existing && existing.quantity >= CUSTOMER_MAX_ITEM_QUANTITY) {
      notify("error", t("customer.maximumOrderQuantity", "The maximum request is 1,000 portions of one item."));
      return;
    }
    setCart((c) => {
      const ex = c.find((x) => x.cartKey === cartKey);
      if (ex) return c.map((x) => (x.cartKey === cartKey ? { ...x, quantity: x.quantity + 1 } : x));
      return [...c, { cartKey, id: item.id, name: item.name, price: effectivePrice, quantity: 1, notes: "", selectedOptions }];
    });
  };

  // Called when the customer taps the + button on a menu card
  const handleAddPress = (item: CartSource) => {
    if (pendingApprovalRequestId !== null) {
      notify("error", t("customer.waitingStaffApproval", "Please wait for staff to review the current order request."));
      return;
    }
    if (isItemSoldOut(item)) return;
    const groups = item.option_groups ?? [];
    if (groups.length === 0) {
      addToCart(item);
      return;
    }
    // Pre-populate with any manager-set defaults before opening the sheet
    const initialSelections: Record<number, Set<number>> = {};
    for (const g of groups) {
      const defaultId = g.default_option_id;
      if (defaultId != null && g.options.some(o => o.id === defaultId)) {
        initialSelections[g.id] = new Set([defaultId]);
      }
    }
    setPendingSelections(initialSelections);
    setOptionSheetItem(item);
  };

  // Confirm selections from the bottom sheet
  const handleSheetConfirm = () => {
    if (!optionSheetItem) return;
    const groups = optionSheetItem.option_groups ?? [];
    // Validate all required groups have a selection
    const missing = groups.filter(g => g.is_required && !(pendingSelections[g.id]?.size ?? 0));
    if (missing.length > 0) {
      notify("error", `Please choose: ${missing.map(g => g.name).join(", ")}`);
      return;
    }
    const selectedOptions: SelectedOption[] = [];
    for (const g of groups) {
      const selected = pendingSelections[g.id];
      if (!selected) continue;
      for (const optId of selected) {
        const opt = g.options.find(o => o.id === optId);
        if (opt) selectedOptions.push({ groupId: g.id, groupName: g.name, optionId: opt.id, optionLabel: opt.label, priceDelta: opt.price_delta });
      }
    }
    addToCart(optionSheetItem, selectedOptions);
    setOptionSheetItem(null);
  };

  const togglePendingOption = (groupId: number, optionId: number, isMulti: boolean) => {
    setPendingSelections(prev => {
      const next = { ...prev };
      if (!isMulti) {
        // single-select: replace
        next[groupId] = new Set([optionId]);
      } else {
        // multi-select: toggle
        const s = new Set(prev[groupId] ?? []);
        if (s.has(optionId)) s.delete(optionId); else s.add(optionId);
        next[groupId] = s;
      }
      return next;
    });
  };


  const setQty = (cartKey: string, q: number) => {
    if (pendingApprovalRequestId !== null) return;
    if (q <= 0) return setCart((c) => c.filter((x) => x.cartKey !== cartKey));
    if (!Number.isSafeInteger(q) || q > CUSTOMER_MAX_ITEM_QUANTITY) {
      notify("error", t("customer.maximumOrderQuantity", "The maximum request is 1,000 portions of one item."));
      return;
    }
    setCart((c) => c.map((x) => (x.cartKey === cartKey ? { ...x, quantity: q } : x)));
  };
  const setNote = (cartKey: string, n: string) =>
    setCart((c) => c.map((x) => (x.cartKey === cartKey ? { ...x, notes: n } : x)));


  // Start the actual countdown (extracted so it can be called after duplicate-warning dismiss)
  const beginCountdown = () => {
    const snapshot = [...cart]; // capture immediately — don't rely on state for async use
    setPendingCart(snapshot);
    pendingCartRef.current = snapshot;
    setConfirmCountdown(5);
    setCartOpen(false);
    if (confirmIntervalRef.current) {
      clearInterval(confirmIntervalRef.current);
    }
    confirmIntervalRef.current = setInterval(() => {
      setConfirmCountdown(prev => {
        if (prev <= 1) {
          if (confirmIntervalRef.current) {
            clearInterval(confirmIntervalRef.current);
            confirmIntervalRef.current = null;
          }
          confirmOrder();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  };

  // Phase 1: customer taps "Send Order"
  const startConfirmation = () => {
    if (!tableInfo || cart.length === 0 || submitCooldown || pendingCart || pendingApprovalRequestId !== null) return;
    // Show in-app warning if an order is still in progress
    if (orders.length > 0 && orders.some(o => o.status !== "ready")) {
      setShowDuplicateWarning(true);
      return;
    }
    beginCountdown();
  };

  // Phase 2: actually place the order (called when countdown hits 0)
  const confirmOrder = async () => {
    const snapshot = pendingCartRef.current; // always fresh — avoids stale closure
    pendingCartRef.current = null;
    setPendingCart(null);
    if (!snapshot || !tableInfo) return;
    setSubmitting(true);
    const body = {
      table_id: tableInfo.id,
      items: snapshot.map((c) => ({
        menu_item_id: c.id,
        quantity: c.quantity,
        notes: c.notes,
        options: c.selectedOptions,
      })),
    };
    const requestStaffApproval = async () => {
      const request = await requestLargeOrderApproval(qrCode, body);
      setPendingApprovalRequestId(request.id);
      setCartOpen(false);
      switchTab("orders");
      notify("success", t(
        "customer.largeOrderAwaitingApproval",
        "Your order request is with the payment counter for review. It is not confirmed until staff approve it.",
      ));
    };

    try {
      if (snapshot.some((item) => item.quantity > NORMAL_MAX_ITEM_QUANTITY)) {
        await requestStaffApproval();
        return;
      }

      const order = await placeOrder(qrCode, body);
      setOrders((current) => {
        if (current.some((existing) => existing.id === order.id)) {
          return current.map((existing) => existing.id === order.id ? order : existing);
        }
        return [order, ...current];
      });
      prevStageRef.current[order.id] = order.status;
      setCart([]);
      switchTab("orders");
      setSubmitCooldown(true);
      setTimeout(() => setSubmitCooldown(false), 3000);
    } catch (error) {
      const message = getApiErrorCode(error) === "ORDER_APPROVAL_ALREADY_PENDING"
        ? t("customer.orderAlreadyAwaitingApproval", "A request from this table is already awaiting staff review.")
        : t("customer.failedSendOrder");
      notify("error", message);
      pendingCartRef.current = snapshot; // restore so user can retry
      setPendingCart(snapshot);
    } finally { setSubmitting(false); }
  };

  // Cancel during countdown — return to cart
  const cancelConfirmation = () => {
    if (confirmIntervalRef.current) {
      clearInterval(confirmIntervalRef.current);
      confirmIntervalRef.current = null;
    }
    pendingCartRef.current = null;
    setPendingCart(null);
    setConfirmCountdown(5);
    setCartOpen(true);
  };

  useEffect(() => {
    return () => {
      if (confirmIntervalRef.current) {
        clearInterval(confirmIntervalRef.current);
        confirmIntervalRef.current = null;
      }
    };
  }, []);

  // Archive a ready order after the user confirms (or countdown runs out)
  const archiveOrder = useCallback(async (orderId: number) => {
    try {
      await customerArchiveOrder(qrCode, orderId);
    } catch { /* non-critical */ }
    setOrders(cur => cur.filter(o => o.id !== orderId));
    const archived = orders.find(o => o.id === orderId);
    if (archived) setArchivedOrders(cur => [{ ...archived, customer_archived_at: new Date().toISOString() }, ...cur]);
    // Clean up countdown state
    setArchiveCountdowns(cur => { const n = { ...cur }; delete n[orderId]; return n; });
    setKeptOrderIds(cur => { const n = new Set(cur); n.delete(orderId); return n; });
  }, [orders, qrCode]);



  const scrollToMenu = (opts?: { skipTabSwitch?: boolean }) => {
    scrollSyncSuppressedRef.current = true;
    if (!opts?.skipTabSwitch) switchTab("menu");

    let attempts = 0;
    const runScroll = () => {
      const scrollEl = document.getElementById("main-scroll");
      const menuEl = document.getElementById("menu-anchor");
      const stickyHeader = document.getElementById("customer-sticky-header");
      if (!scrollEl || !menuEl) {
        if (attempts++ < 24) requestAnimationFrame(runScroll);
        else scrollSyncSuppressedRef.current = false;
        return;
      }

      const containerTop = scrollEl.getBoundingClientRect().top;
      const menuTop = menuEl.getBoundingClientRect().top;
      const headerOffset = (stickyHeader?.offsetHeight ?? 0) + 12;
      const targetTop = scrollEl.scrollTop + (menuTop - containerTop) - headerOffset;
      scrollEl.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
    };

    requestAnimationFrame(() => requestAnimationFrame(runScroll));
    window.setTimeout(() => {
      scrollSyncSuppressedRef.current = false;
    }, 700);
  };

  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return sortMenuItems(
      menu.filter((i) => i.name.toLowerCase().includes(q) || i.description.toLowerCase().includes(q)),
      menuSort,
      i18n.language,
    );
  }, [menu, query, menuSort, i18n.language]);
  const showSearch = query.trim().length > 0;

  // Order tracking has been disabled as per business requirements.
  // The system relies on physical printed tickets for order fulfillment.

  return (
    <div className="customer-viewport-shell flex w-full overflow-hidden bg-transparent text-foreground animate-fade-in" dir={i18n.dir()}>
      <aside className="basis-1/5 sm:basis-[23%] md:basis-1/5 lg:basis-[11%] xl:basis-[10%] min-w-[3.25rem] max-w-[5rem] sm:max-w-[7rem] md:max-w-none h-full border-e border-border/60 bg-card/30 flex flex-col shrink-0 overflow-y-auto px-1 pt-[max(0.75rem,var(--safe-top))] pb-[max(0.75rem,var(--safe-bottom))] sm:px-2 sm:pt-4 sm:pb-4 md:pt-5 md:pb-5 shadow-[var(--shadow-soft)] z-50 no-scrollbar">
        <nav className="flex flex-col gap-1 sm:gap-1.5">
          {([
            { id: "home", label: t("customer.home"), icon: Home },
            { id: "menu", label: t("customer.menu"), icon: UtensilsCrossed },
            { id: "orders", label: t("customer.orders"), icon: Receipt },
            { id: "feedback", label: t("customer.feedback.tab"), icon: MessageSquare },
          ] as const).map(({ id, label, icon: Icon }) => {
            const active = tab === id;
            const badge = id === "orders" ? orders.filter(o => o.status === "ready" && !celebratedIds.has(o.id)).length : 0;
            return (
              <button
                key={id}
                onClick={() => {
                  if (id === "menu") {
                    scrollToMenu();
                    return;
                  }
                  switchTab(id);
                  if (id === "home" || id === "orders" || id === "feedback") document.getElementById("main-scroll")?.scrollTo({ top: 0, behavior: "smooth" });
                }}
                className={`relative flex flex-col items-center justify-center gap-1 rounded-xl px-1 py-1.5 text-[0.55rem] font-semibold transition-all sm:gap-1.5 sm:rounded-2xl sm:py-2 sm:text-[0.6rem] md:py-2.5 md:text-[0.65rem] ${
                  active ? "bg-primary text-primary-foreground shadow-md scale-[1.02]" : "text-foreground/50 hover:bg-muted/50 hover:text-foreground/80"
                }`}
              >
                <span className="relative grid place-items-center">
                  <Icon className={`relative h-4 w-4 transition-transform duration-300 sm:h-5 sm:w-5 md:h-[1.35rem] md:w-[1.35rem] ${active ? "scale-110" : ""}`} strokeWidth={active ? 2.4 : 2} />
                  {badge > 0 && (
                    <span className="absolute -right-2 -top-1 grid h-4 w-4 place-items-center rounded-full bg-berry text-[0.55rem] font-bold text-berry-foreground shadow-sm animate-pulse-soft">
                      {badge}
                    </span>
                  )}
                  {id === "feedback" && hasUnseenFeedbackResponse && (
                    <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-berry border-2 border-card shadow-sm animate-pulse-soft animate-duration-1000" />
                  )}
                </span>
                <span className="w-full min-w-0 px-0.5 text-center leading-snug break-words hyphens-auto">{label}</span>
              </button>
            );
          })}

          <button
            onClick={async () => {
              if (!tableInfo) return;
              try {
                await callStaff(tableInfo.id);
                notify("success", t("customer.staffNotified"));
              } catch (e) {
                notify("error", t("customer.failedNotifyStaff"));
              }
            }}
            className="relative mt-1 flex flex-col items-center justify-center gap-1 rounded-xl px-1 py-1.5 text-[0.55rem] font-semibold transition-all text-accent hover:bg-accent/10 active:scale-95 sm:mt-1.5 sm:gap-1.5 sm:rounded-2xl sm:py-2 sm:text-[0.6rem] md:py-2.5 md:text-[0.65rem]"
          >
            <span className="relative grid place-items-center bg-accent text-accent-foreground p-1 rounded-lg shadow-sm sm:p-1.5 sm:rounded-xl">
              <Smile className="relative h-3.5 w-3.5 sm:h-4 sm:w-4" strokeWidth={2.4} />
            </span>
            <span className="w-full min-w-0 px-0.5 text-center leading-snug break-words hyphens-auto">{t("customer.callStaff")}</span>
          </button>
          {(tab === "orders" || tab === "feedback") && (
            <HelpModal
              title={t("customer.helpTitle", "Customer")}
              sections={getCustomerHelpSections(t)}
              triggerLabel={t("ui.helpShort", "Help")}
              triggerClassName="h-auto w-full flex-col gap-1 rounded-xl px-1 py-2 text-[0.55rem] text-foreground/60 shadow-none sm:py-2.5 sm:text-[0.6rem]"
            />
          )}
        </nav>

        <div className="mt-3 flex flex-col gap-1 animate-fade-in sm:mt-4 sm:gap-1.5 md:mt-5">
          <div className="w-7 h-[2px] bg-border/60 mx-auto mb-1.5 rounded-full sm:mb-2" />

          {categories.map((c) => {
            const Icon = CAT_ICON[c] || UtensilsCrossed;
            const active = c === category;
            return (
              <button
                key={c}
                onClick={() => {
                  setCategory(c);
                  scrollToMenu();
                }}
                className={`flex flex-col items-center justify-center gap-1 rounded-xl px-1 py-1 text-[0.54rem] transition-all sm:gap-1.5 sm:rounded-2xl sm:py-1.5 sm:text-[0.6rem] md:text-[0.65rem] ${
                  active ? "bg-accent/15 text-accent font-bold ring-1 ring-accent/30" : "text-foreground/60 hover:bg-muted/50 font-medium"
                }`}
              >
                <div className={`grid place-items-center rounded-lg p-1 sm:rounded-xl sm:p-1.5 ${active ? 'bg-accent text-accent-foreground shadow-sm scale-110 transition-transform' : 'bg-muted/50 text-foreground/50'}`}>
                  <Icon className="h-3.5 w-3.5 sm:h-4 sm:w-4 md:h-[1.1rem] md:w-[1.1rem]" strokeWidth={active ? 2.5 : 2} />
                </div>
                <span className="w-full min-w-0 px-0.5 text-center leading-snug break-words hyphens-auto">{categoryLabel(c)}</span>
              </button>
            );
          })}
        </div>
      </aside>

      <div className="min-w-0 flex-1 h-full relative flex flex-col bg-background/50">
        <main id="main-scroll" className={`min-h-0 min-w-0 flex-1 overflow-y-auto relative no-scrollbar ${cart.length > 0 && !cartOpen && tab !== "orders" && tab !== "feedback" ? "pb-40" : "pb-8"}`}>

      {tableLoadFailed && !cartOpen && (
        <div role="alert" className="mx-3 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive sm:mx-5">
          <p>{t("customer.failedLoadTable")}</p>
          <button
            type="button"
            onClick={() => setStartupRetryVersion((version) => version + 1)}
            className="shrink-0 rounded-full border border-current px-4 py-2 text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {t("customer.retry", "Try again")}
          </button>
        </div>
      )}

      {/* ══ 8-SECOND CONFIRMATION OVERLAY ═════════════════════════════════ */}


      {pendingCart && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-background/95 backdrop-blur-md animate-fade-up px-6">
          <button
            type="button"
            aria-label={t("ui.close")}
            title={t("ui.close")}
            onClick={cancelConfirmation}
            className="fixed right-4 top-4 z-[51] grid h-10 w-10 place-items-center rounded-full border border-border/70 bg-card text-foreground shadow-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <X className="h-5 w-5" />
          </button>
          {/* Final polish: circular glass card, refined ticks, engraved inner ring, elegant serif number */}
          <div className="relative mb-6" aria-hidden>
            <div className="rounded-full flex items-center justify-center bg-white/6 backdrop-blur-md" style={{ width: 160, height: 160 }}>
              <svg width="140" height="140" viewBox="0 0 96 96" className="-rotate-90">
                <defs>
                  <linearGradient id="ringGradFinal" x1="0%" x2="100%">
                    <stop offset="0%" stopColor="hsl(var(--accent))" stopOpacity="1" />
                    <stop offset="100%" stopColor="hsl(var(--accent))" stopOpacity="1" />
                  </linearGradient>
                </defs>

                <circle cx="48" cy="48" r="42" fill="none" stroke="hsl(var(--muted))" strokeWidth="2.5" opacity="0.28" />
                <circle cx="48" cy="48" r="34" fill="none" stroke="hsl(var(--muted))" strokeWidth="1.4" opacity="0.14" />

                {Array.from({ length: 72 }).map((_, i) => (
                  <line
                    key={i}
                    x1="48"
                    y1="6"
                    x2="48"
                    y2={i % 6 === 0 ? 14 : 10}
                    transform={`rotate(${(360 / 72) * i} 48 48)`}
                    stroke="hsl(var(--muted))"
                    strokeWidth={i % 6 === 0 ? 1.2 : 0.8}
                    strokeLinecap="round"
                    opacity={0.36}
                  />
                ))}

                <circle
                  cx="48"
                  cy="48"
                  r="42"
                  fill="none"
                  stroke="url(#ringGradFinal)"
                  strokeWidth="4.5"
                  strokeLinecap="round"
                  strokeDasharray={2 * Math.PI * 42}
                  strokeDashoffset={2 * Math.PI * 42 * (1 - confirmCountdown / 5)}
                  style={{ transition: "stroke-dashoffset 0.88s cubic-bezier(.22,.9,.2,1)" }}
                />
              </svg>

              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <span className="countdown-display countdown-emboss" style={{ fontSize: 44, fontWeight: 800, lineHeight: 1 }}>{confirmCountdown}</span>
                <span className="mt-1 text-[11px] text-foreground/60 uppercase tracking-wider">{t("customer.confirming")}</span>
              </div>
            </div>
          </div>
          <h2 className="font-1 text-2xl font-semibold mb-1">{t("customer.confirmOrder")}</h2>
          <p className="text-sm text-foreground/55 mb-6 text-center">{t("customer.confirmDesc1")}<br/>{t("customer.confirmDesc2")}</p>
          {/* Mini receipt preview */}
          <div className="w-full max-w-xs rounded-2xl border border-border bg-card/80 px-4 py-3 mb-6 space-y-1.5 max-h-52 overflow-y-auto">
            {pendingCart.map(item => (
              <div key={item.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="font-semibold truncate">{item.quantity}× {item.name}</span>
                <span className="shrink-0 text-foreground/60">{formatRM(item.price * item.quantity)}</span>
              </div>
            ))}
            <div className="border-t border-border/60 pt-1.5 flex justify-between font-bold">
              <span>{t("customer.total")}</span>
              <span>{formatRM(pendingCart.reduce((s, i) => s + i.price * i.quantity, 0))}</span>
            </div>
          </div>
          <button
            onClick={cancelConfirmation}
            className="w-full max-w-xs rounded-2xl border-2 border-destructive/60 py-3 text-sm font-bold text-destructive transition hover:bg-destructive/5 active:scale-95"
          >
            {t("customer.cancelGoBack")}
          </button>
        </div>
      )}

      {/* ══ DUPLICATE ORDER WARNING DIALOG ══════════════════════════════════ */}
      {showDuplicateWarning && (
        <div className="popup-backdrop fixed inset-0 z-[100] flex items-center justify-center px-5">
          <div className="popup-surface relative w-full max-w-sm rounded-[28px] overflow-hidden animate-fade-up">
            <button
              type="button"
              aria-label={t("ui.close")}
              title={t("ui.close")}
              onClick={() => setShowDuplicateWarning(false)}
              className="absolute right-4 top-4 z-20 grid h-10 w-10 place-items-center rounded-full border border-border/70 bg-card/95 text-foreground shadow-sm backdrop-blur hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              <X className="h-5 w-5" />
            </button>
            <div className="popup-frame-header px-6 py-5 pr-16">
              <div className="mb-3 grid h-12 w-12 place-items-center rounded-2xl border border-amber-200 bg-white/80 text-amber-700 shadow-sm">
                <span className="text-2xl">⚠️</span>
              </div>
              <h2 className="font-1 text-xl font-bold leading-snug text-slate-900">{t("customer.dupTitle")}</h2>
              <p className="mt-1 text-sm text-slate-600">{t("customer.dupDesc")}</p>
            </div>
            <div className="px-5 py-4 flex flex-col gap-2.5">
              <button
                onClick={() => { setShowDuplicateWarning(false); beginCountdown(); }}
                className="w-full rounded-2xl py-3.5 text-sm font-bold text-white transition active:scale-95"
                style={{ background: "var(--gradient-hero)" }}
              >
                {t("customer.dupYes")}
              </button>
              <button
                onClick={() => setShowDuplicateWarning(false)}
                className="w-full rounded-2xl border-2 border-border py-3 text-sm font-semibold text-foreground/70 transition hover:bg-black/5 active:scale-95"
              >
                {t("customer.dupCancel")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============ TOP BAR (sticky, app-like) ============ */}
      {tab !== "orders" && tab !== "feedback" && (
      <div
        id="customer-sticky-header"
        className={`sticky top-0 z-30 px-3 sm:px-5 cream-frost transition-[padding] duration-300 ${
          headerCollapsed ? "pt-2 pb-2" : "pt-4 pb-3"
        }`}
      >
        <div className={`absolute left-3 sm:left-5 z-40 transition-[top] duration-300 ${headerCollapsed ? "top-2" : "top-4"}`}>
          <SettingsModal />
        </div>
        <div className={`absolute right-3 sm:right-5 z-40 transition-[top] duration-300 ${headerCollapsed ? "top-2" : "top-4"}`}>
          <HelpModal
            title={t("customer.helpTitle", "Customer")}
            sections={getCustomerHelpSections(t)}
            triggerLabel={t("ui.helpShort", "Help")}
            triggerClassName="h-10 w-auto flex-row gap-2 rounded-full px-3 py-2 text-xs text-foreground/70 shadow-sm [&>svg]:h-4 [&>svg]:w-4"
          />
        </div>

        {/* Expanded crest — logo beside welcome (pl clears settings button) */}
        <div
          className={`flex items-center justify-start gap-3 overflow-hidden ps-[3.25rem] pe-[6rem] transition-all duration-300 ${
            headerCollapsed
              ? "pointer-events-none max-h-0 opacity-0"
              : "mt-2 max-h-20 opacity-100"
          }`}
          aria-hidden={headerCollapsed}
        >
          <img
            src={bpDragonflyGardenLogo}
            alt=""
            className="h-11 w-11 shrink-0 object-contain"
            decoding="async"
          />
          <div className="min-w-0 text-start">
            <p className="text-[0.6rem] font-bold uppercase tracking-[0.28em] text-foreground/55">
              {t("customer.welcome")}
            </p>
            <p
              className="mt-0.5 font-1 text-lg font-semibold leading-tight"
              style={{ fontVariationSettings: '"opsz" 96, "SOFT" 50' }}
            >
              {tableGreeting.line}
            </p>
          </div>
        </div>

        {/* Collapsed mini row — shows while scrolling */}
        <div
          className={`flex items-center justify-start gap-2 ps-[3.25rem] pe-[6rem] transition-all duration-300 ${
            headerCollapsed ? "mt-1 max-h-14 opacity-100" : "max-h-0 overflow-hidden opacity-0"
          }`}
          aria-hidden={!headerCollapsed}
        >
          <img
            src={bpDragonflyGardenLogo}
            alt=""
            className="h-8 w-8 shrink-0 object-contain"
            decoding="async"
          />
          <div className="min-w-0 leading-tight">
            <p className="text-[0.55rem] font-bold uppercase tracking-[0.24em] text-foreground/55">
              {t("customer.welcome")}
            </p>
            <p className="truncate font-1 text-sm font-semibold">{tableGreeting.line}</p>
          </div>
        </div>

        {/* Search */}
        <div
          className={`relative transition-[margin] duration-300 ${headerCollapsed ? "mt-1.5" : "mt-2.5"}`}
          ref={searchWrapRef}
        >
          <div
            className={`flex items-center gap-2 rounded-full px-4 transition-all focus-within:ring-2 focus-within:ring-accent/60 ${
              headerCollapsed ? "py-2" : "py-2.5"
            }`}
            style={{
              background: "linear-gradient(180deg, hsl(44 75% 98%) 0%, hsl(42 60% 95%) 100%)",
              boxShadow: "var(--shadow-soft), inset 0 1px 0 hsl(40 90% 96% / 0.9)",
              border: "1px solid hsl(40 35% 78% / 0.7)",
            }}
          >
            <Search className="h-4 w-4 text-primary/60" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("customer.searchMenu")}
              className="min-w-0 flex-1 bg-transparent text-sm placeholder:text-foreground/40 focus:outline-none"
            />
            {query && (
              <button
                onClick={() => setQuery("")}
                className="text-foreground/40 hover:text-foreground/70 transition-colors"
                aria-label={t("customer.clearSearch")}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Search results popup — live as you type */}
          {showSearch && (
            <div className="absolute left-0 right-0 top-full z-40 mt-2 overflow-hidden rounded-3xl border border-border/60 bg-card shadow-[var(--shadow-deep)] animate-scale-in">
              <div className="border-b border-border/60 px-4 py-2.5">
                <p className="text-[0.65rem] font-bold uppercase tracking-[0.22em] text-foreground/50">
                  {searchResults.length > 0
                    ? `${searchResults.length} ${t("customer.resultsFor")} "${query}"`
                    : `${t("customer.noMatchesFor")} "${query}"`}
                </p>
              </div>

              {searchResults.length === 0 ? (
                <div className="px-5 py-8 text-center">
                  <div className="mx-auto mb-2 grid h-10 w-10 place-items-center rounded-full bg-muted">
                    <Leaf className="h-4 w-4 text-foreground/40" />
                  </div>
                  <p className="font-1 text-sm text-foreground/70">
                    {t("customer.notOnMenu")}
                  </p>
                  <p className="mt-1 text-xs text-foreground/40">
                    {t("customer.tryBrowseMenu")}
                  </p>
                </div>
              ) : (
                <ul className="max-h-[60vh] divide-y divide-border/60 overflow-y-auto">
                  {searchResults.map((item) => (
                    <li
                      key={`search-${item.id}`}
                      className={`relative flex items-center gap-3 px-4 py-3 ${isItemSoldOut(item) ? "sold-out-item-card" : ""}`}
                    >
                      {isItemSoldOut(item) && <SoldOutStamp label={t("customer.soldOut")} />}
                      <div className="grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-xl bg-muted">
                        {item.image_url ? (
                          <img
                            src={item.image_url}
                            alt={item.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <Leaf className="h-4 w-4 text-foreground/40" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-1 text-sm font-semibold leading-tight">
                          {item.name}
                        </p>
                        <p className="mt-0.5 text-[0.7rem] text-foreground/50">
                          {item.category_name} · {formatRM(item.price)}
                        </p>
                      </div>
                      <button
                        disabled={isItemSoldOut(item)}
                        onClick={() => addToCart(item)}
                        aria-label={`${isItemSoldOut(item) ? t("customer.soldOut") : t("customer.order")} ${item.name}`}
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full text-xs font-bold shadow-[var(--shadow-soft)] transition active:scale-95 ${isItemSoldOut(item) ? "h-8 w-8 justify-center bg-muted p-0 text-foreground/50" : "bg-primary px-3 py-1.5 text-primary-foreground"}`}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        {!isItemSoldOut(item) && t("customer.order")}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
      )}

      {/* ============ HOME / MENU SCREEN ============ */}
      {tab !== "orders" && tab !== "feedback" && (
      <div className={swoosh === "right" ? "animate-swoosh-in-right" : swoosh === "left" ? "animate-swoosh-in-left" : undefined}>
      {/* ============ HERO (app banner) ============ */}
      <header
        ref={heroRef}
        className="relative mx-3 mt-2 mb-4 rounded-[28px] p-4 text-primary-foreground sm:mx-5 sm:mt-3 sm:mb-6 sm:p-5"
        style={{
          background: "var(--gradient-hero)",
          boxShadow: "var(--shadow-deep)",
          transform: "translateY(calc(var(--py,0px) * -0.3))",
        }}
      >
        {/* sparkles */}
        {[...Array(5)].map((_, i) => (
          <span key={i} className="sparkle" style={{
            top: `${15 + (i * 17) % 70}%`, left: `${10 + (i * 23) % 75}%`,
            animationDelay: `${i * 0.5}s`,
          }} />
        ))}

        <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-1 text-[0.62rem] font-bold uppercase tracking-[0.18em] backdrop-blur">
          <Leaf className="h-3 w-3 text-accent-soft" /> {t("customer.farmToTable")}
        </span>

        <h1 className="mt-3 font-1 text-[1.6rem] sm:text-[2.3rem] font-bold leading-[0.95] tracking-tight text-balance"
          style={{ fontVariationSettings: '"opsz" 144, "SOFT" 50' }}>
          {t("customer.goodnessOf")}<br />
          <span className="italic" style={{
            background: "linear-gradient(135deg, hsl(40 95% 78%) 0%, hsl(36 95% 65%) 50%, hsl(28 90% 55%) 100%)",
            WebkitBackgroundClip: "text",
            backgroundClip: "text",
            color: "transparent",
          }}>{t("customer.nature")}</span>, {t("customer.servedFresh")}.
        </h1>
        <p className="mt-2.5 max-w-[16rem] text-[0.85rem] leading-snug text-primary-foreground/80">
          {t("customer.browseSub")}
        </p>

        <button
          onClick={() => scrollToMenu()}
          className="btn-gold mt-4 inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-[0.9rem] sm:px-6 sm:py-3 sm:text-[1rem]"
        >
          {t("customer.exploreMenu")} <ArrowRight className="h-4 w-4" />
        </button>
      </header>

      {/* Active order tracker now lives on the dedicated Orders Status screen. */}

      {/* ============ SPOTLIGHT (chef's favourite) ============ */}
      {spotlights.length > 0 && (
        <>
          <div className="section-head">
            <div>
              <span className="eyebrow">{t("customer.thisWeek")}</span>
              <h2 className="mt-1">{t("customer.chefsFav")}</h2>
            </div>
          </div>
          {spotlights.map((spotlight) => (
          <section key={spotlight.id} className="relative mx-3 mb-5 sm:mx-5 sm:mb-7 rounded-[28px] text-primary-foreground animate-fade-up"
            style={{ background: "var(--gradient-spotlight)", boxShadow: "var(--shadow-deep)" }}>
            {/* shimmer */}
            <span aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden rounded-[28px]">
              <span className="absolute -top-4 -left-4 h-32 w-1/2 bg-white/10 blur-2xl"
                style={{ animation: "shimmer-sweep 3.4s ease-in-out infinite" }} />
            </span>

            <div className="flex items-start gap-4 p-5">
              {spotlight.image_url && (
                <div className="relative h-20 w-20 sm:h-28 sm:w-28 shrink-0 rounded-2xl ring-2 ring-accent/60 shadow-2xl">
                  <img src={spotlight.image_url} alt={spotlight.name} className="h-full w-full object-cover rounded-2xl" />
                  {renderCartQuantityBadge(spotlight.id)}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <span className="inline-flex items-center gap-1 rounded-full bg-accent/95 px-2 py-0.5 text-[0.6rem] font-bold uppercase tracking-widest text-accent-foreground">
                  <Flame className="h-3 w-3" /> {t("customer.popular")}
                </span>
                <h3 className="mt-2 font-1 text-lg sm:text-2xl font-bold leading-[1.05] text-balance">{spotlight.name}</h3>
                <p className="mt-1.5 line-clamp-2 text-[0.78rem] text-primary-foreground/75">
                  {spotlight.description}
                </p>
                <div className="mt-3 flex items-end justify-between">
                  <div>
                    {spotlight.is_promo && spotlight.promo_affects_price && spotlight.promo_discount_percent ? (
                      <>
                        <span className="font-1 text-xl sm:text-2xl font-bold text-accent">{formatRM(getMenuItemPrice(spotlight))}</span>
                        <span className="text-[0.65rem] text-primary-foreground/50 line-through ml-2">{formatRM(spotlight.price)}</span>
                      </>
                    ) : (
                      <>
                        <span className="font-1 text-xl sm:text-2xl font-bold text-accent">{formatRM(spotlight.price)}</span>
                        <span className="text-[0.65rem] text-primary-foreground/50 line-through ml-2">{formatRM(spotlight.price * 1.2)}</span>
                      </>
                    )}
                  </div>
                  <button
                    disabled={isItemSoldOut(spotlight)}
                    onClick={() => handleAddPress(spotlight)}
                    className="grid h-10 min-w-10 place-items-center rounded-full bg-white px-2 text-berry shadow-lg active:scale-90 disabled:cursor-not-allowed"
                    aria-label={isItemSoldOut(spotlight) ? t("customer.soldOut") : t("customer.add")}
                  >
                    <Plus className="h-5 w-5" />
                  </button>
                </div>
              </div>
            </div>
          </section>
          ))}
        </>
      )}

      {/* ============ PROMOS (peek carousel) ============ */}
      {promos.length > 0 && (
        <>
          <div className="section-head">
            <div>
              <span className="eyebrow">{t("customer.todayOffers")}</span>
              <h2 className="mt-1">{t("customer.hotDeals")}</h2>
            </div>
            <span className="text-xs text-foreground/50">{promos.length} {t("customer.live")}</span>
          </div>
          <div className="mb-5 sm:mb-7 -mx-0 flex snap-x-mandatory gap-3 overflow-x-auto px-3 sm:px-5 pb-3 no-scrollbar">
            {promos.map((p) => (
              <article
                key={p.id}
                className="snap-start relative flex w-[88%] sm:w-[78%] shrink-0 rounded-[22px] text-primary-foreground shadow-[var(--shadow-pop)]"
                style={{ background: "var(--gradient-berry)" }}
              >
                {renderCartQuantityBadge(p.id)}
                {/* winged accent removed per request */}
                {p.image_url && (
                  <img src={p.image_url} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full rounded-[22px] object-cover opacity-50 mix-blend-overlay" />
                )}
                <div className="relative flex flex-1 flex-col justify-between p-4">
                  <div>
                    <span className="inline-block rounded-md bg-white/95 px-1.5 py-0.5 text-[0.58rem] font-extrabold uppercase tracking-widest text-berry">
                      {p.promo_label === "PRE-ORDER 3 DAYS" ? t("customer.preOrder3Days") : p.promo_label || t("customer.promoFallback")}
                    </span>
                    <h3 className="mt-2 font-1 text-xl font-bold leading-tight text-balance">{p.name}</h3>
                  </div>
                  <div className="mt-3 flex items-end justify-between">
                    <div>
                      <p className="text-[0.6rem] uppercase tracking-widest opacity-70">{t("customer.from")}</p>
                      {p.is_promo && p.promo_affects_price && p.promo_discount_percent ? (
                        <div className="flex flex-col text-start">
                          <span className="text-[0.7rem] opacity-75 line-through leading-none">{formatRM(p.price)}</span>
                          <span className="font-1 text-xl font-bold leading-tight">{formatRM(getMenuItemPrice(p))}</span>
                        </div>
                      ) : (
                        <p className="font-1 text-xl font-bold">{formatRM(p.price)}</p>
                      )}
                    </div>
                    <button
                      disabled={isItemSoldOut(p)}
                      onClick={() => handleAddPress(p)}
                      className="grid h-10 min-w-10 place-items-center rounded-full bg-white px-2 text-berry shadow-lg active:scale-90 disabled:cursor-not-allowed"
                      aria-label={isItemSoldOut(p) ? t("customer.soldOut") : t("customer.add")}
                    >
                      <Plus className="h-5 w-5" />
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </>
      )}

      {/* ============ RECOMMENDED (peek horizontal cards) ============ */}
      {recommended.length > 0 && (
        <>
          <div className="section-head">
            <div>
              <span className="eyebrow">{t("customer.pickedForYou")}</span>
              <h2 className="mt-1">{t("customer.recommended")}</h2>
            </div>
            <button onClick={() => scrollToMenu()}>{t("customer.viewAll")} <ChevronRight className="h-3 w-3" /></button>
          </div>
          <div className="mb-6 sm:mb-8 flex snap-x-mandatory gap-3 overflow-x-auto px-3 sm:px-5 pb-3 no-scrollbar">
            {recommended.map((item) => (
              <article
                key={`rec-${item.id}`}
                className="snap-start group relative flex w-44 shrink-0 flex-col rounded-[20px] bg-card shadow-[var(--shadow-soft)] transition-all active:scale-[0.98]"
              >
                {/* winged accent removed per request */}
                <div className="relative aspect-[4/3] overflow-hidden rounded-t-[20px]">
                  {item.image_url ? (
                    <img src={item.image_url} alt={item.name} loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-700 group-hover:scale-110" />
                  ) : (
                    <div className="grid h-full w-full place-items-center bg-muted text-muted-foreground" aria-hidden="true">
                      <Soup className="h-10 w-10" />
                    </div>
                  )}
                  {renderCartQuantityBadge(item.id)}
                  {item.is_popular && (
                    <span className="absolute left-2 top-2 inline-flex items-center gap-0.5 rounded-md bg-accent px-1.5 py-0.5 text-[0.58rem] font-extrabold uppercase text-accent-foreground shadow">
                      <Star className="h-2.5 w-2.5 fill-current" /> {t("customer.top")}
                    </span>
                  )}
                </div>
                <div className="flex flex-1 flex-col p-2.5">
                  <h3 className="font-1 text-sm font-semibold leading-tight line-clamp-1">{item.name}</h3>
                  <p className="mt-0.5 text-[0.65rem] text-foreground/50 line-clamp-1">{categoryLabel(item.category_name)}</p>
                  <div className="mt-1 flex items-end justify-between gap-2">
                    {item.is_promo && item.promo_affects_price && item.promo_discount_percent ? (
                      <div className="flex min-w-0 flex-col text-start">
                        <span className="text-[0.7rem] text-foreground/45 line-through leading-none">{formatRM(item.price)}</span>
                        <span className="font-1 text-base font-bold text-rose-600 dark:text-rose-400 leading-tight">{formatRM(getMenuItemPrice(item))}</span>
                      </div>
                    ) : (
                      <p className="font-1 text-base font-bold text-primary">{formatRM(item.price)}</p>
                    )}
                    <button
                      type="button"
                      disabled={isItemSoldOut(item)}
                      onClick={(e) => { e.stopPropagation(); handleAddPress(item); }}
                      className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground shadow-lg transition active:scale-90 disabled:cursor-not-allowed disabled:bg-muted disabled:text-foreground/40"
                      aria-label={isItemSoldOut(item) ? `${t("customer.soldOut")} ${item.name}` : `${t("customer.add")} ${item.name}`}
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </>
      )}

      {/* ============ FULL MENU ============ */}
      <div id="menu-anchor" className="scroll-mt-40 px-3 sm:px-5">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <span className="eyebrow">{t("customer.farmMenu")}</span>
            <h2 className="mt-1 font-1 text-[1.3rem] sm:text-[1.6rem] font-bold leading-tight">{t("customer.allGoodness")}</h2>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-foreground/50">{filtered.length} {t("customer.items")}</span>
            <Select value={menuSort} onValueChange={(value) => setMenuSort(value as MenuSort)}>
              <SelectTrigger aria-label={t("customer.sortMenu")} className="h-8 w-[150px] px-2 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">{t("customer.sortDefault")}</SelectItem>
                <SelectItem value="name-asc">{t("customer.sortNameAsc")}</SelectItem>
                <SelectItem value="name-desc">{t("customer.sortNameDesc")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Sticky category icons removed and relocated to Sidebar */}

        {loading ? (
          <div className="space-y-4">
            <p role="status" aria-live="polite" className="py-2 text-center text-sm font-medium text-foreground/60">
              {t("customer.loadingMenu", "Loading menu…")}
            </p>
            {[...Array(6)].map((_, i) => (
              <MenuItemSkeleton key={i} />
            ))}
          </div>
        ) : menuLoadFailed ? (
          <div role="alert" className="rounded-3xl border border-dashed border-border bg-card/50 px-6 py-12 text-center">
            <p className="font-medium text-foreground/70">{t("customer.failedLoadMenu")}</p>
            <button
              type="button"
              onClick={() => setStartupRetryVersion((version) => version + 1)}
              className="mt-4 rounded-full bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              {t("customer.retry", "Try again")}
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-border bg-card/50 px-6 py-12 text-center">
            <Search className="mx-auto mb-2 h-8 w-8 text-foreground/30" />
            <p className="font-1 text-lg text-foreground/60">{t("customer.noMatches")}</p>
            <p className="mt-1 text-sm text-foreground/40">{t("customer.tryDifferentSearch")}</p>
          </div>
        ) : category === "All" ? (
          /* ── GROUPED VIEW: show section headings when "All" is selected ── */
          <div className="space-y-8">
            {(() => {
              // Build an ordered list of category names that have visible items
              const orderedCatNames = categoriesFromApi.length > 0
                ? categoriesFromApi.map(c => c.name).filter(name => filtered.some(i => i.category_name === name))
                : Array.from(new Set(filtered.map(i => i.category_name)));
              // Items with no matched category go last under their own name
              const seenCats = new Set(orderedCatNames);
              filtered.forEach(i => { if (!seenCats.has(i.category_name)) orderedCatNames.push(i.category_name); });

              return orderedCatNames.map(catName => {
                const sectionItems = filtered.filter(i => i.category_name === catName);
                if (sectionItems.length === 0) return null;
                return (
                  <div key={catName}>
                    {/* Section heading */}
                    <div className="flex items-center gap-3 mb-4">
                      <div className="flex flex-col">
                        <h3 className="font-1 text-[1.1rem] font-bold leading-tight">{categoryLabel(catName)}</h3>
                        <div className="h-0.5 w-10 bg-accent/60 rounded-full mt-1" />
                      </div>
                      <span className="text-xs text-foreground/40 font-medium">{sectionItems.length} {t("customer.items")}</span>
                    </div>
                    <ul className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                      {sectionItems.map((item, idx) => {
                        const pattern = patterns.find(p => p.id === item.pattern_id);
                        const patternImage = item.pattern_image_url || pattern?.image_url || item.default_pattern_image_url;
                        return (
                        <li
                          key={item.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => setSelectedMenuItem(item)}
                          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSelectedMenuItem(item); } }}
                          className={`group card-luxe p-3 transition-all active:scale-[0.99] hover:-translate-y-0.5 hover:shadow-[var(--shadow-pop)] ${isItemSoldOut(item) ? 'sold-out-item-card' : ''} relative ${item.card_size === 'large' ? 'md:col-span-2 lg:col-span-2 flex flex-row' : item.card_size === 'extra_large' ? 'col-span-full flex flex-row' : 'flex gap-3'}`}
                          style={{ animation: `fade-up 0.5s var(--ease-out) ${Math.min(idx * 30, 400)}ms both` }}
                        >
                          {renderCartQuantityBadge(item.id)}
                          {isItemSoldOut(item) && <SoldOutStamp label={t("customer.soldOut")} />}
                          {patternImage && (
                            <div className="absolute inset-0 z-0 pointer-events-none">
                              <img
                                src={patternImage}
                                alt={t("m.pattern.overlayAlt")}
                                className="h-full w-full object-cover"
                                loading="lazy"
                                decoding="async"
                                style={{
                                  opacity: pattern?.opacity ?? 0.4,
                                  transform: `scale(${pattern?.zoom ?? 1}) rotate(${pattern?.rotation ?? 0}deg) scaleX(${pattern?.flip_horizontal ? -1 : 1}) scaleY(${pattern?.flip_vertical ? -1 : 1})`,
                                  mixBlendMode: 'multiply'
                                }}
                              />
                              {pattern?.fade_direction && pattern.fade_direction !== 'none' && (
                                <div className="absolute inset-0"
                                  style={{
                                    background: `linear-gradient(${
                                      pattern.fade_direction === 'right-to-left' ? 'to left' :
                                      pattern.fade_direction === 'left-to-right' ? 'to right' :
                                      pattern.fade_direction === 'top-to-bottom' ? 'to bottom' :
                                      'to top'
                                    }, transparent, white)`,
                                    opacity: (pattern.fade_intensity ?? 0.5)
                                  }}
                                />
                              )}
                            </div>
                          )}
                          {item.card_size === 'extra_large' ? (
                            <>
                              <div className="relative w-1/2 h-[11.05rem] sm:h-[13.26rem] overflow-hidden rounded-2xl bg-primary/5 z-10">
                                {item.image_url ? (
                                  <img src={item.image_url} alt={item.name} loading="lazy"
                                    className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-110" />
                                ) : (
                                  <div className="flex h-full w-full items-center justify-center"
                                    style={{ background: "linear-gradient(135deg, hsl(var(--primary)/0.08), hsl(var(--accent)/0.18))" }}>
                                    <Leaf className="h-7 w-7 text-leaf/60" />
                                  </div>
                                )}
                                {(item.is_popular || item.is_promo) && (
                                  <span className={`absolute left-1 top-1 inline-flex items-center gap-1 rounded-full px-2 py-1 text-[0.6rem] font-black uppercase shadow ${item.is_popular ? 'bg-accent text-accent-foreground' : 'bg-amber-500 text-white'}`}>
                                    {item.is_popular ? (
                                      <><Star className="h-2.5 w-2.5 fill-current" /> {t("customer.popular")}</>
                                    ) : (
                                      item.promo_label || t("customer.promoFallback")
                                    )}
                                  </span>
                                )}
                              </div>
                              <div className="flex min-w-0 flex-1 flex-col relative z-10 pt-2 sm:pt-0 sm:pl-3 w-1/2 text-start">
                                <div className="flex items-start justify-between gap-2">
                                  <h3 className="font-1 text-[1rem] font-semibold leading-tight">
                                    {item.name}
                                  </h3>
                                </div>
                                <p className="mt-0.5 line-clamp-3 text-[0.75rem] leading-snug text-foreground/55">
                                  {item.description || t("customer.descriptionFallback")}
                                </p>
                                <div className="mt-auto flex items-end justify-between pt-3">
                                  <div>
                                    {item.is_promo && item.promo_affects_price && item.promo_discount_percent ? (
                                      <div className="flex flex-col text-start">
                                        <span className="text-[0.7rem] text-foreground/45 line-through leading-none">{formatRM(item.price)}</span>
                                        <span className="font-1 text-base font-bold text-rose-600 dark:text-rose-400 leading-tight">{formatRM(getMenuItemPrice(item))}</span>
                                      </div>
                                    ) : (
                                      <p className="font-1 text-base font-bold text-primary">{formatRM(item.price)}</p>
                                    )}
                                    {item.is_promo && <p className="text-[0.6rem] font-semibold uppercase tracking-[0.2em] text-amber-600 mt-0.5">{t("customer.special")}</p>}
                                  </div>
                                  <button
                                    disabled={isItemSoldOut(item)}
                                    onClick={(e) => { e.stopPropagation(); handleAddPress(item); }}
                                    aria-label={`${isItemSoldOut(item) ? t("customer.soldOut") : t("customer.add")} ${item.name}`}
                                    className={`transition active:scale-90 ${isItemSoldOut(item) ? "grid h-8 w-8 place-items-center rounded-full bg-muted text-foreground/50" : "inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full bg-primary px-3.5 py-1.5 text-xs font-bold text-primary-foreground shadow-[var(--shadow-soft)] hover:bg-primary-glow"}`}
                                  >
                                    <Plus className="h-3.5 w-3.5" />
                                    {!isItemSoldOut(item) && t("customer.add")}
                                  </button>
                                </div>
                              </div>
                            </>
                          ) : (
                            <>
                              <div className={`relative overflow-hidden rounded-2xl bg-primary/5 z-10 ${item.card_size === 'large' ? 'w-1/2 h-[6.5rem] sm:h-[7.8rem]' : 'h-20 w-20 sm:h-24 sm:w-24'}`}>
                                {item.image_url ? (
                                  <img src={item.image_url} alt={item.name} loading="lazy"
                                    className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-110" />
                                ) : (
                                  <div className="flex h-full w-full items-center justify-center"
                                    style={{ background: "linear-gradient(135deg, hsl(var(--primary)/0.08), hsl(var(--accent)/0.18))" }}>
                                    <Leaf className="h-7 w-7 text-leaf/60" />
                                  </div>
                                )}
                                {(item.is_popular || item.is_promo) && (
                                  <span className={`absolute left-1 top-1 inline-flex items-center gap-1 rounded-full px-2 py-1 text-[0.6rem] font-black uppercase shadow ${item.is_popular ? 'bg-accent text-accent-foreground' : 'bg-amber-500 text-white'}`}>
                                    {item.is_popular ? (
                                      <><Star className="h-2.5 w-2.5 fill-current" /> {t("customer.popular")}</>
                                    ) : (
                                      item.promo_label || t("customer.promoFallback")
                                    )}
                                  </span>
                                )}
                              </div>
                              <div className={`flex min-w-0 flex-1 flex-col relative z-10 ${item.card_size === 'large' ? 'w-1/2 text-start' : 'text-start'}`}>
                                <div className="flex items-start justify-between gap-2">
                                  <h3 className="font-1 text-[1rem] font-semibold leading-tight">
                                    {item.name}
                                  </h3>
                                </div>
                                <p className="mt-0.5 line-clamp-2 text-[0.75rem] leading-snug text-foreground/55">
                                  {item.description || t("customer.descriptionFallback")}
                                </p>
                                <div className="mt-auto flex items-end justify-between pt-2">
                                  <div>
                                    {item.is_promo && item.promo_affects_price && item.promo_discount_percent ? (
                                      <div className="flex flex-col text-start">
                                        <span className="text-[0.7rem] text-foreground/45 line-through leading-none">{formatRM(item.price)}</span>
                                        <span className="font-1 text-base font-bold text-rose-600 dark:text-rose-400 leading-tight">{formatRM(getMenuItemPrice(item))}</span>
                                      </div>
                                    ) : (
                                      <p className="font-1 text-base font-bold text-primary">{formatRM(item.price)}</p>
                                    )}
                                    {item.is_promo && <p className="text-[0.6rem] font-semibold uppercase tracking-[0.2em] text-amber-600 mt-0.5">{t("customer.special")}</p>}
                                  </div>
                                  <button
                                    disabled={isItemSoldOut(item)}
                                    onClick={(e) => { e.stopPropagation(); handleAddPress(item); }}
                                    aria-label={`${isItemSoldOut(item) ? t("customer.soldOut") : t("customer.add")} ${item.name}`}
                                    className={`transition active:scale-90 ${isItemSoldOut(item) ? "grid h-8 w-8 place-items-center rounded-full bg-muted text-foreground/50" : "inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full bg-primary px-3.5 py-1.5 text-xs font-bold text-primary-foreground shadow-[var(--shadow-soft)] hover:bg-primary-glow"}`}
                                  >
                                    <Plus className="h-3.5 w-3.5" />
                                    {!isItemSoldOut(item) && t("customer.add")}
                                  </button>
                                </div>
                              </div>
                            </>
                          )}
                        </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              });
            })()}
          </div>
        ) : (
          /* ── FLAT VIEW: a specific category is selected ── */
          <ul className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {filtered.map((item, idx) => {
              const pattern = patterns.find(p => p.id === item.pattern_id);
              const patternImage = item.pattern_image_url || pattern?.image_url || item.default_pattern_image_url;
              return (
              <li
                key={item.id}
                role="button"
                tabIndex={0}
                onClick={() => setSelectedMenuItem(item)}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSelectedMenuItem(item); } }}
                className={`group card-luxe p-3 transition-all active:scale-[0.99] hover:-translate-y-0.5 hover:shadow-[var(--shadow-pop)] ${isItemSoldOut(item) ? 'sold-out-item-card' : ''} relative ${item.card_size === 'large' ? 'md:col-span-2 lg:col-span-2' : item.card_size === 'extra_large' ? 'md:col-span-2 lg:col-span-2 xl:col-span-2' : ''} ${item.card_size === 'extra_large' ? 'flex flex-col sm:flex-row sm:gap-4' : 'flex gap-3'}`}
                style={{ animation: `fade-up 0.5s var(--ease-out) ${Math.min(idx * 30, 400)}ms both` }}
              >
                {renderCartQuantityBadge(item.id)}
                {isItemSoldOut(item) && <SoldOutStamp label={t("customer.soldOut")} />}
                {patternImage && (
                  <div className="absolute inset-0 z-0 pointer-events-none">
                    <img
                      src={patternImage}
                      alt={t("m.pattern.overlayAlt")}
                      className="h-full w-full object-cover"
                      style={{
                        opacity: pattern?.opacity ?? 0.4,
                        transform: `scale(${pattern?.zoom ?? 1}) rotate(${pattern?.rotation ?? 0}deg) scaleX(${pattern?.flip_horizontal ? -1 : 1}) scaleY(${pattern?.flip_vertical ? -1 : 1})`,
                        mixBlendMode: 'multiply'
                      }}
                    />
                    {pattern?.fade_direction && pattern.fade_direction !== 'none' && (
                      <div className="absolute inset-0"
                        style={{
                          background: `linear-gradient(${
                            pattern.fade_direction === 'right-to-left' ? 'to left' :
                            pattern.fade_direction === 'left-to-right' ? 'to right' :
                            pattern.fade_direction === 'top-to-bottom' ? 'to bottom' :
                            'to top'
                          }, transparent, white)`,
                          opacity: (pattern.fade_intensity ?? 0.5)
                        }}
                      />
                    )}
                  </div>
                )}
                {item.card_size === 'extra_large' ? (
                  <>
                    <div className="relative w-1/2 h-[11.05rem] sm:h-[13.26rem] overflow-hidden rounded-2xl bg-primary/5 z-10">
                      {item.image_url ? (
                        <img src={item.image_url} alt={item.name} loading="lazy"
                          className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-110" />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center"
                          style={{ background: "linear-gradient(135deg, hsl(var(--primary)/0.08), hsl(var(--accent)/0.18))" }}>
                          <Leaf className="h-7 w-7 text-leaf/60" />
                        </div>
                      )}
                      {(item.is_popular || item.is_promo) && (
                        <span className={`absolute left-1 top-1 inline-flex items-center gap-1 rounded-full px-2 py-1 text-[0.6rem] font-black uppercase shadow ${item.is_popular ? 'bg-accent text-accent-foreground' : 'bg-amber-500 text-white'}`}>
                          {item.is_popular ? (
                            <><Star className="h-2.5 w-2.5 fill-current" /> {t("customer.popular")}</>
                          ) : (
                            item.promo_label || t("customer.promoFallback")
                          )}
                        </span>
                      )}
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col relative z-10 pt-2 sm:pt-0 sm:pl-3 w-1/2 text-start">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-1 text-[1rem] font-semibold leading-tight">
                          {item.name}
                        </h3>
                      </div>
                      <p className="mt-0.5 line-clamp-3 text-[0.75rem] leading-snug text-foreground/55">
                        {item.description || t("customer.descriptionFallback")}
                      </p>
                      <div className="mt-auto flex items-end justify-between pt-3">
                        <div>
                          <p className="text-[0.58rem] font-medium uppercase tracking-widest text-foreground/40">{categoryLabel(item.category_name)}</p>
                          {item.is_promo && item.promo_affects_price && item.promo_discount_percent ? (
                            <div className="flex flex-col text-start mt-1">
                              <span className="text-[0.7rem] text-foreground/45 line-through leading-none">{formatRM(item.price)}</span>
                              <span className="font-1 text-base font-bold text-rose-600 dark:text-rose-400 leading-tight">{formatRM(getMenuItemPrice(item))}</span>
                            </div>
                          ) : (
                            <p className="font-1 text-base font-bold text-primary mt-1">{formatRM(item.price)}</p>
                          )}
                        </div>
                        <button
                          disabled={isItemSoldOut(item)}
                          onClick={(e) => { e.stopPropagation(); handleAddPress(item); }}
                          aria-label={`${isItemSoldOut(item) ? t("customer.soldOut") : t("customer.add")} ${item.name}`}
                          className={`transition active:scale-90 ${isItemSoldOut(item) ? "grid h-8 w-8 place-items-center rounded-full bg-muted text-foreground/50" : "inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full bg-primary px-3.5 py-1.5 text-xs font-bold text-primary-foreground shadow-[var(--shadow-soft)] hover:bg-primary-glow"}`}
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {!isItemSoldOut(item) && t("customer.add")}
                        </button>
                      </div>
                    </div>
                  </>
                  ) : (
                  <>
                    <div className={`relative overflow-hidden rounded-2xl bg-primary/5 z-10 ${item.card_size === 'large' ? 'w-1/2 h-[6.5rem] sm:h-[7.8rem]' : 'h-20 w-20 sm:h-24 sm:w-24'}`}>
                      {item.image_url ? (
                        <img src={item.image_url} alt={item.name} loading="lazy"
                          className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-110" />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center"
                          style={{ background: "linear-gradient(135deg, hsl(var(--primary)/0.08), hsl(var(--accent)/0.18))" }}>
                          <Leaf className="h-7 w-7 text-leaf/60" />
                        </div>
                      )}
                      {(item.is_popular || item.is_promo) && (
                        <span className={`absolute left-1 top-1 inline-flex items-center gap-1 rounded-full px-2 py-1 text-[0.6rem] font-black uppercase shadow ${item.is_popular ? 'bg-accent text-accent-foreground' : 'bg-amber-500 text-white'}`}>
                          {item.is_popular ? (
                            <><Star className="h-2.5 w-2.5 fill-current" /> {t("customer.popular")}</>
                          ) : (
                            item.promo_label || t("customer.promoFallback")
                          )}
                        </span>
                      )}
                    </div>
                    <div className={`flex min-w-0 flex-1 flex-col relative z-10 ${item.card_size === 'large' ? 'w-1/2 text-start' : 'text-start'}`}>
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-1 text-[1rem] font-semibold leading-tight">
                          {item.name}
                        </h3>
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-[0.75rem] leading-snug text-foreground/55">
                        {item.description || t("customer.descriptionFallback")}
                      </p>
                      <div className="mt-auto flex items-end justify-between pt-2">
                        <div>
                          <p className="text-[0.58rem] font-medium uppercase tracking-widest text-foreground/40">{categoryLabel(item.category_name)}</p>
                          {item.is_promo && item.promo_affects_price && item.promo_discount_percent ? (
                            <div className="flex flex-col text-start mt-1">
                              <span className="text-[0.7rem] text-foreground/45 line-through leading-none">{formatRM(item.price)}</span>
                              <span className="font-1 text-base font-bold text-rose-600 dark:text-rose-400 leading-tight">{formatRM(getMenuItemPrice(item))}</span>
                            </div>
                          ) : (
                            <p className="font-1 text-base font-bold text-primary mt-1">{formatRM(item.price)}</p>
                          )}
                        </div>
                        <button
                          disabled={isItemSoldOut(item)}
                          onClick={(e) => { e.stopPropagation(); handleAddPress(item); }}
                          aria-label={`${isItemSoldOut(item) ? t("customer.soldOut") : t("customer.add")} ${item.name}`}
                          className={`transition active:scale-90 ${isItemSoldOut(item) ? "grid h-8 w-8 place-items-center rounded-full bg-muted text-foreground/50" : "inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full bg-primary px-3.5 py-1.5 text-xs font-bold text-primary-foreground shadow-[var(--shadow-soft)] hover:bg-primary-glow"}`}
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {!isItemSoldOut(item) && t("customer.add")}
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </li>
              );
            })}
          </ul>
        )}

        {/* End plate */}
        <div className="relative mt-8 flex flex-col items-center gap-2 py-6">
          <DragonflyMark className="h-10 w-10 opacity-40" />
          <p className="font-1 text-sm italic text-foreground/40">{t("customer.endOfGarden")}</p>
        </div>
      </div>
      </div>
      )}

      <Dialog open={!!selectedMenuItem} onOpenChange={(open) => { if (!open) setSelectedMenuItem(null); }}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>{selectedMenuItem?.name}</DialogTitle>
            <p className="text-sm text-foreground/60 mt-1">{selectedMenuItem ? categoryLabel(selectedMenuItem.category_name) : ""}</p>
          </DialogHeader>
          <div className="grid gap-6 lg:grid-cols-[1.3fr_0.9fr]">
            <div className="space-y-4">
              {selectedMenuItem?.image_url ? (
                <div className={`relative ${isItemSoldOut(selectedMenuItem) ? "sold-out-item-card" : ""}`}>
                  <img
                    src={selectedMenuItem.image_url}
                    alt={selectedMenuItem.name}
                    className="h-72 w-full rounded-3xl object-cover"
                  />
                  {renderCartQuantityBadge(selectedMenuItem.id)}
                  {isItemSoldOut(selectedMenuItem) && <SoldOutStamp label={t("customer.soldOut")} />}
                </div>
              ) : (
                <div className={`relative flex h-72 items-center justify-center rounded-3xl bg-primary/10 ${selectedMenuItem && isItemSoldOut(selectedMenuItem) ? "sold-out-item-card" : ""}`}>
                  <Leaf className="h-14 w-14 text-leaf/60" />
                  {selectedMenuItem && isItemSoldOut(selectedMenuItem) && <SoldOutStamp label={t("customer.soldOut")} />}
                </div>
              )}
              <div className="space-y-4 text-sm leading-relaxed text-foreground/80">
                <p>{selectedMenuItem?.description || t("customer.descriptionFallback")}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-3xl border border-border/70 bg-muted/50 p-4">
                    <p className="text-xs uppercase tracking-[0.24em] text-foreground/60">{t("customer.price")}</p>
                    {selectedMenuItem && selectedMenuItem.is_promo && selectedMenuItem.promo_affects_price && selectedMenuItem.promo_discount_percent ? (
                      <div className="flex items-center gap-2 mt-2">
                        <span className="text-sm text-foreground/45 line-through leading-none">{formatRM(selectedMenuItem.price)}</span>
                        <span className="text-lg font-bold text-rose-600 dark:text-rose-400 leading-tight">{formatRM(getMenuItemPrice(selectedMenuItem))}</span>
                      </div>
                    ) : (
                      <p className="mt-2 text-lg font-semibold text-primary">{formatRM(selectedMenuItem?.price ?? 0)}</p>
                    )}
                  </div>
                  <div className="rounded-3xl border border-border/70 bg-muted/50 p-4">
                    <p className="text-xs uppercase tracking-[0.24em] text-foreground/60">{t("customer.status")}</p>
                    <p className={`mt-2 text-lg font-semibold ${selectedMenuItem && isItemSoldOut(selectedMenuItem) ? "text-destructive" : "text-foreground"}`}>
                      {selectedMenuItem && isItemSoldOut(selectedMenuItem) ? t("customer.soldOut") : t("customer.available")}
                    </p>
                  </div>
                </div>
                {selectedMenuItem?.option_groups?.length ? (
                  <div className="rounded-3xl border border-border/70 bg-muted/50 p-4">
                    <p className="font-semibold">{t("customer.customizations")}</p>
                    <p className="mt-1 text-sm text-foreground/70">{t("customer.customizationHelp")}</p>
                  </div>
                ) : null}
              </div>
            </div>
            <div className="space-y-4">
              <div className="rounded-3xl border border-border/70 bg-card/80 p-4">
                <p className="text-sm uppercase tracking-[0.24em] text-foreground/60">{t("customer.quickView")}</p>
                <ul className="mt-3 space-y-3 text-sm text-foreground/80">
                  {selectedMenuItem?.is_promo && <li className="font-semibold text-accent">{t("customer.new")}</li>}
                  {selectedMenuItem?.is_popular && <li className="font-semibold text-primary">{t("customer.popular")}</li>}
                  {selectedMenuItem?.notes && <li>{selectedMenuItem.notes}</li>}
                </ul>
              </div>
              <div className="flex flex-col gap-3">
                {(!selectedMenuItem || !isItemSoldOut(selectedMenuItem)) && (
                  <button
                    disabled={!selectedMenuItem}
                    onClick={() => selectedMenuItem && handleAddPress(selectedMenuItem)}
                    aria-live="polite"
                    className={`inline-flex items-center justify-center rounded-full px-4 py-3 text-sm font-semibold text-white transition ${selectedMenuItem && isItemSoldOut(selectedMenuItem) ? "bg-muted text-foreground/50 pointer-events-none" : selectedMenuItemCartCount > 0 ? "bg-emerald-700 hover:bg-emerald-800" : "bg-primary hover:bg-primary-glow"}`}
                  >
                    {selectedMenuItemCartCount > 0 ? (
                    <><Check className="mr-2 h-4 w-4" />{t("customer.addedToCart", { count: selectedMenuItemCartCount })}</>
                    ) : (
                      <><Plus className="mr-2 h-4 w-4" />{t("customer.addToOrder")}</>
                    )}
                  </button>
                )}
                <button
                  onClick={() => setSelectedMenuItem(null)}
                  className="rounded-full border border-border bg-background px-4 py-3 text-sm font-semibold"
                >
                  {t("customer.close")}
                </button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ============ ORDERS STATUS SCREEN ============ */}
      {tab === "orders" && (
        <div key="orders-screen" className={tabDir === "right" ? "animate-swoosh-in-right" : "animate-swoosh-in-left"}>
          {/* Page header — matches home tone */}
          <header
            className="relative mx-5 mt-3 mb-6 rounded-[28px] p-5 text-primary-foreground"
            style={{ background: "var(--gradient-hero)", boxShadow: "var(--shadow-deep)" }}
          >
            {[...Array(4)].map((_, i) => (
              <span key={i} className="sparkle" style={{
                top: `${20 + (i * 19) % 60}%`, left: `${15 + (i * 27) % 70}%`,
                animationDelay: `${i * 0.6}s`,
              }} />
            ))}
            <h1 className="font-1 text-[2rem] font-bold leading-[0.95] tracking-tight text-center">
              <span className="italic text-accent">
                <span className="not-italic" aria-hidden="true">🌸</span>
                {t("customer.yourOrders")}
                <span className="not-italic" aria-hidden="true">🌸</span>
              </span>
            </h1>
          </header>

          {pendingApprovalRequestId !== null && (
            <section role="status" className="mx-5 mb-6 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
              {t(
                "customer.staffReviewPending",
                "Your exceptional order request is waiting for payment-counter staff. It is not confirmed yet.",
              )}
            </section>
          )}

          {(orders.length > 0 || archivedOrders.length > 0 || history.length > 0) && (
            <div className="mx-5 mb-4 flex justify-end">
              <Select value={orderDateSort} onValueChange={(value) => setOrderDateSort(value as OrderDateSort)}>
                <SelectTrigger aria-label={t("customer.sortOrders")} className="h-8 w-[150px] px-2 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="newest">{t("customer.sortNewest")}</SelectItem>
                  <SelectItem value="oldest">{t("customer.sortOldest")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          {/* Active orders */}
          {orders.length === 0 ? (
            <section className="mx-5 mb-8 rounded-[24px] border border-dashed border-border bg-card/60 px-6 py-12 text-center animate-fade-up">
              <div className="mx-auto mb-3 grid h-14 w-14 place-items-center rounded-full bg-primary/10">
                <Soup className="h-6 w-6 text-primary" />
              </div>
              <h2 className="font-1 text-xl font-semibold">{t("customer.noOrdersYet")}</h2>
              <p className="mt-1.5 text-sm text-foreground/55">
                {t("customer.onceYouSend")}
              </p>
              <button
                onClick={() => scrollToMenu()}
                className="mt-5 inline-flex items-center gap-2 rounded-full bg-primary px-5 py-2.5 text-sm font-bold text-primary-foreground shadow-[var(--shadow-soft)] transition active:scale-95"
              >
                {t("customer.browseMenu")} <ArrowRight className="h-4 w-4" />
              </button>
            </section>
          ) : (
            <div className="mx-5 mb-8 space-y-6">
              <div className="flex items-end justify-between">
                <span className="eyebrow">{t("customer.inProgress")}</span>
                <span className="text-xs text-foreground/50">{t("customer.ordersActiveCount", { count: orders.length })}</span>
              </div>
              {sortedOrders.map((o) => {
                const RC = "hsl(44,70%,97%)";
                const timeStr = o.created_at
                  ? formatTimestampTime12Hour(o.created_at)
                  : null;
                return (
                  <div key={o.id} className="relative animate-scale-in">
                    <div style={{ filter: "drop-shadow(0 6px 20px rgba(0,0,0,0.14))" }}>

                      {/* ── ZIGZAG top edge — fixed 16 px teeth, count auto-adjusts ── */}
                      <svg width="100%" height="10" style={{ display: "block" }}>
                        <defs>
                          <pattern id={`zz-${o.id}`} x="0" y="0" width="16" height="10" patternUnits="userSpaceOnUse">
                            <polygon points="0,10 8,0 16,10" fill={RC}/>
                          </pattern>
                        </defs>
                        <rect width="100%" height="10" fill={`url(#zz-${o.id})`}/>
                      </svg>

                      {/* ── Receipt body ── */}
                      <div style={{ background: RC }} className="px-5 pt-1 pb-4">
                        {/* Header: order # + status pill + archive countdown */}
                        <div className="flex items-start justify-between mb-4">
                          <div>
                            <p className="text-[0.58rem] font-bold uppercase tracking-[0.22em] opacity-40">{t("customer.ticket")}</p>
                            <h2 className="font-1 text-[2.2rem] font-bold leading-none tracking-tight" style={{ color:"hsl(140,30%,18%)" }}>#{o.daily_ticket_number || o.id}</h2>
                            <p className="text-[0.7rem] opacity-50 mt-0.5">{o.table_number}{timeStr && ` · ${timeStr}`}</p>
                          </div>
                          <div>
                            {/* Dismiss button removed as per requirement - system handles archiving */}
                          </div>
                        </div>

                        <div className="border-t-2 mb-4" style={{ borderColor:"hsl(40,20%,68%)" }}/>

                        {/* Items with per-item status */}
                        <div className="space-y-3 mb-4">
                          {(o.items || []).map(item => {
                            const iReady = item.item_status === "ready";
                            const iCook  = item.item_status === "preparing";
                            return (
                              <div key={item.id}>
                                <div className="flex items-start justify-between gap-3">
                                  <div className="flex gap-2.5 min-w-0">
                                    <span className="text-xs font-extrabold shrink-0 w-5 mt-px" style={{ color:"hsl(140,30%,28%)" }}>{item.quantity}×</span>
                                    <div className="min-w-0">
                                      <p className="text-sm font-semibold leading-snug">{item.item_name}</p>
                                      {item.notes && <p className="text-[0.68rem] opacity-40 italic mt-0.5">"{item.notes}"</p>}
                                      {item.options_json && (() => {
                                        const opts = parseDisplayOptions(item.options_json);
                                        return opts.length ? (
                                          <ul className="text-[0.68rem] opacity-50 mt-0.5 list-disc pl-3.5 space-y-0.5">
                                            {opts.map((opt, index) => {
                                              const priceSuffix = opt.delta && opt.delta > 0 ? ` (+${formatRM(opt.delta)})` : "";
                                              return <li key={index}>{opt.option}{priceSuffix}</li>;
                                            })}
                                          </ul>
                                        ) : null;
                                      })()}
                                    </div>
                                  </div>
                                  {item.price_at_order_time != null && (
                                    <span className="text-sm font-bold shrink-0" style={{ color:"hsl(140,30%,22%)" }}>
                                      {formatRM(item.price_at_order_time * item.quantity)}
                                    </span>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        <div className="border-t border-dashed mb-3 mt-3" style={{ borderColor:"hsl(40,20%,68%)" }}/>
                        
                         {/* Pricing removed from customer receipt UI as per request */}
                         <div className="border-t-2 mb-4 mt-3" style={{ borderColor:"hsl(40,20%,68%)" }}/>
                         <p className="text-xs text-center opacity-60" style={{ color:"hsl(140,20%,35%)" }}>
                           {t("customer.orderPlaced")}
                         </p>
                      </div>

                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* ── Archived orders section (toggleable, off by default) ─────── */}
          {archivedOrders.length > 0 && (
            <div className="mx-5 mb-8">
              <button
                onClick={() => setShowArchived(v => !v)}
                className="flex items-center gap-2 w-full text-left mb-2"
              >
                <span className="eyebrow flex-1">{t("customer.archivedTickets")}</span>
                <span className="text-[0.65rem] text-foreground/40">{archivedOrders.length} · {showArchived ? t("customer.archivedHide") : t("customer.archivedShow")}</span>
              </button>
              {showArchived && (
                <ul className="divide-y divide-border/60 overflow-hidden rounded-2xl border border-border/60 bg-card/70">
                  {sortedArchivedOrders.map(o => (
                    <li key={`arch-${o.id}`} className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
                      <div className="min-w-0">
                        <p className="font-semibold text-foreground/70">{t("customer.ticketLabel", { number: o.daily_ticket_number || o.id })}</p>
                        <p className="text-foreground/40 truncate">{(o.items||[]).map(i=>`${i.quantity}× ${i.item_name}`).join(", ")}</p>
                      </div>
                      <span className="shrink-0 font-1 text-foreground/55">
                        {(() => {
                          const st = Number(o.total_price);
                          const scRate = Number(o.service_charge_rate ?? 0.10);
                          const vatRate = Number(o.vat_rate ?? 0.06);
                          const sc = st * scRate;
                          const vat = (st + sc) * vatRate;
                          const rT = st + sc + vat;
                          return formatRM(Math.round(rT * 20) / 20);
                        })()}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}


          {/* History — compact, low-key */}
          {history.length > 0 && (
            <div className="mx-5 mb-8">
              <div className="mb-2 flex items-end justify-between">
                <span className="eyebrow">{t("customer.history")}</span>
                <span className="text-[0.65rem] text-foreground/40">{t("customer.historyPastCount", { count: history.length })}</span>
              </div>
              <ul className="divide-y divide-border/60 overflow-hidden rounded-2xl border border-border/60 bg-card/70">
                {sortedHistory.map((o) => (
                  <li key={`hist-${o.id}`} className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <Check className="h-3.5 w-3.5 shrink-0 text-leaf" />
                      <span className="truncate font-medium text-foreground/70">{t("customer.ticketLabel", { number: o.daily_ticket_number || o.id })}</span>
                      <span className="truncate text-foreground/40">· {t("customer.historyItemCount", { count: o.items?.length || 0 })}</span>
                    </div>
                    <span className="shrink-0 font-1 text-foreground/55">{formatRM(Number((o as OrderWithVat).total_with_vat || (() => {
                      const st = Number(o.total_price);
                      const scRate = Number(o.service_charge_rate ?? 0.10);
                      const vatRate = Number(o.vat_rate ?? 0.06);
                      const sc = st * scRate;
                      const vat = (st + sc) * vatRate;
                      return Math.round((st + sc + vat) * 20) / 20;
                    })()))}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* End plate */}
          <div className="relative mt-4 flex flex-col items-center gap-2 py-6">
            <DragonflyMark className="h-9 w-9 opacity-40" />
            <p className="font-1 text-xs italic text-foreground/40">{t("customer.endOfOrders")}</p>
          </div>
        </div>
      )}

      {tab === "feedback" && (
        <CustomerFeedbackPanel
          qrCode={customerStorageKey}
          tableId={tableInfo?.id ?? null}
          orders={orders}
          notify={notify}
          onSuccess={() => setTab("home")}
          myFeedback={feedbackList}
          loadingMine={loadingFeedback}
          onRefreshFeedback={loadFeedbackList}
        />
      )}

      {/* ============ CART SHEET ============ */}
      {cartOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center" role="dialog">
          <div className="popup-backdrop absolute inset-0 animate-fade-up" onClick={() => setCartOpen(false)} />
          <div className="popup-surface relative w-full max-w-2xl h-[88vh] rounded-t-[32px] border border-white/60 animate-slide-down md:rounded-[32px] md:mb-4 overflow-hidden">
            <div className="relative flex h-full flex-col overflow-hidden">
              <div className="min-h-0 flex-1 overflow-y-auto p-5 pb-[calc(10rem+env(safe-area-inset-bottom))]">
                <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-foreground/15" />
            <div className="popup-dialog-header mb-4 flex items-center justify-between">
              <div>
                <span className="eyebrow">{t("customer.checkout")}</span>
                <h2 className="mt-1 font-1 text-2xl font-semibold">{t("customer.yourCart")}</h2>
              </div>
              <button
                type="button"
                aria-label={t("ui.close")}
                title={t("ui.close")}
                onClick={() => setCartOpen(false)}
                className="grid h-9 w-9 place-items-center rounded-full bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {pendingApprovalRequestId !== null && (
              <p role="status" className="mb-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
                {t(
                  "customer.staffReviewPending",
                  "Your exceptional order request is waiting for payment-counter staff. It is not confirmed yet.",
                )}
              </p>
            )}
            {pendingApprovalRequestId === null && cart.some((item) => item.quantity > NORMAL_MAX_ITEM_QUANTITY) && (
              <p role="status" className="mb-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
                {t(
                  "customer.largeOrderReviewNotice",
                  "More than 99 portions of an item requires payment-counter approval and is not confirmed until staff accept it.",
                )}
              </p>
            )}

            <ul className="space-y-3">
              {cart.map((c) => (
                <li key={c.id} className="rounded-2xl border border-border bg-card p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="font-1 text-base font-semibold leading-tight">{c.name}</h3>
                      <p className="text-xs text-foreground/50">{formatRM(c.price)} {t("customer.priceEach")}</p>
                      {/* Selected options */}
                      {c.selectedOptions.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {c.selectedOptions.map((o, i) => (
                            <span key={i} className="inline-flex items-center gap-0.5 rounded-full bg-primary/8 px-2 py-0.5 text-[0.62rem] font-medium text-primary border border-primary/20">
                              {o.optionLabel}{o.priceDelta > 0 ? ` +${formatRM(o.priceDelta)}` : ""}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <strong className="font-1 text-base">{formatRM(c.price * c.quantity)}</strong>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-3">
                    <div className="inline-flex items-center gap-2 rounded-full bg-muted p-1">
                      <button disabled={pendingApprovalRequestId !== null} onClick={() => setQty(c.cartKey, c.quantity - 1)} className="grid h-8 w-8 place-items-center rounded-full bg-background shadow-sm active:scale-90 disabled:opacity-50">
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      <input
                        aria-label={t("customer.quantityForItem", { itemName: c.name, defaultValue: `Quantity for ${c.name}` })}
                        type="number"
                        min="1"
                        max={CUSTOMER_MAX_ITEM_QUANTITY}
                        step="1"
                        value={c.quantity}
                        disabled={pendingApprovalRequestId !== null}
                        onChange={(event) => {
                          const quantity = event.currentTarget.valueAsNumber;
                          if (Number.isSafeInteger(quantity) && quantity > 0) setQty(c.cartKey, quantity);
                        }}
                        className="w-16 rounded-lg bg-background px-1 py-1 text-center font-semibold tabular-nums disabled:opacity-50"
                      />
                      <button disabled={pendingApprovalRequestId !== null || c.quantity >= CUSTOMER_MAX_ITEM_QUANTITY} onClick={() => setQty(c.cartKey, c.quantity + 1)} className="grid h-8 w-8 place-items-center rounded-full bg-primary text-primary-foreground active:scale-90 disabled:opacity-50">
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <input
                      value={c.notes}
                      onChange={(e) => setNote(c.cartKey, e.target.value)}
                      disabled={pendingApprovalRequestId !== null}
                      placeholder={t("customer.anyNotes")}
                      className="min-w-0 flex-1 rounded-full border border-border bg-background px-3 py-1.5 text-xs placeholder:text-foreground/40 focus:outline-none focus:ring-2 focus:ring-ring"
                    />
                  </div>
                </li>

              ))}
            </ul>

            {/* Upselling Section */}
            {recommendations.length > 0 && !recsLoading && (
              <div className="mt-6 mb-2">
                <div className="flex items-center gap-2 mb-3">
                  <Sparkles className="h-4 w-4 text-accent" />
                  <h3 className="font-1 text-sm font-semibold">{t("customer.perfectPairings")}</h3>
                  {recommendations[0]?.is_fallback && <span className="text-xs text-foreground/40 ml-auto italic">{t("customer.popularChoices")}</span>}
                </div>
                <div className="flex gap-3 overflow-x-auto pb-2 snap-x-mandatory no-scrollbar -mx-2 px-2">
                  {recommendations.map(rec => (
                    <div key={`rec-${rec.id}`} className={`snap-start shrink-0 w-36 rounded-xl border border-border bg-card overflow-hidden shadow-sm flex flex-col ${isItemSoldOut(rec) ? "sold-out-item-card" : ""}`}>
                      <div className="h-20 w-full bg-muted overflow-hidden relative">
                        {rec.image_url ? (
                          <img src={rec.image_url} alt={rec.name} className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center bg-primary/5 text-primary/30"><Leaf className="h-6 w-6"/></div>
                        )}
                        {renderCartQuantityBadge(rec.id)}
                        {isItemSoldOut(rec) && <SoldOutStamp label={t("customer.soldOut")} />}
                        {!rec.is_fallback && (
                          <div className="absolute top-1 left-1 bg-white/90 backdrop-blur rounded text-[0.55rem] font-bold px-1 py-0.5 text-accent-foreground shadow-sm">
                            {t("customer.oftenBoughtTogether")}
                          </div>
                        )}
                      </div>
                      <div className="p-2 flex flex-col flex-1">
                        <p className="font-1 text-xs font-semibold leading-tight line-clamp-2">{rec.name}</p>
                        <div className="mt-auto pt-2 flex items-center justify-between">
                          <span className="text-xs font-bold text-primary">{formatRM(rec.price)}</span>
                          <button 
                            type="button"
                            disabled={isItemSoldOut(rec)}
                            onClick={() => addToCart(rec)}
                            aria-label={isItemSoldOut(rec) ? `${t("customer.soldOut")} ${rec.name}` : `${t("customer.add")} ${rec.name}`}
                            className="bg-primary text-white grid place-items-center h-6 w-6 rounded-full active:scale-90 disabled:cursor-not-allowed disabled:bg-muted"
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

              </div>
              <div className="absolute inset-x-0 bottom-0 z-10 rounded-b-[32px] bg-background border-t border-border/60 shadow-[0_-10px_30px_rgba(15,23,42,0.12)]">
                <div className="px-5 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-4">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-foreground/60">{t("customer.total")}</span>
                    <strong className="font-1 text-2xl font-semibold">{formatRM(total)}</strong>
                  </div>
                  {!tableInfo && !tableLoadFailed && (
                    <p role="status" aria-live="polite" className="mb-3 text-center text-xs text-foreground/60">
                      {t("customer.checkingTable", "Checking this table before ordering…")}
                    </p>
                  )}
                  {tableLoadFailed && (
                    <div role="alert" className="mb-3 text-center text-xs text-destructive">
                      <p>{t("customer.failedLoadTable")}</p>
                      <button
                        type="button"
                        onClick={() => setStartupRetryVersion((version) => version + 1)}
                        className="mt-2 rounded-full border border-current px-4 py-2 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                      >
                        {t("customer.retry", "Try again")}
                      </button>
                    </div>
                  )}
                  <PetalButton variant="emerald" size="lg" disabled={submitting || cart.length === 0 || !tableInfo || submitCooldown || !!pendingCart || pendingApprovalRequestId !== null} onClick={startConfirmation} className="w-full">
                    {pendingApprovalRequestId !== null
                      ? t("customer.awaitingStaffReview", "Awaiting staff review")
                      : submitCooldown
                        ? t("customer.orderSent")
                        : submitting
                          ? t("customer.sending")
                          : t("customer.sendOrder")}
                  </PetalButton>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
        </main>
        {/* Floating cart summary */}
        {cart.length > 0 && !cartOpen && tab !== "orders" && tab !== "feedback" && !pendingCart && (
          <div className="absolute bottom-[max(1rem,var(--safe-bottom))] left-3 right-3 z-50 mx-auto max-w-sm pointer-events-none">
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="checkout-button pointer-events-auto w-full"
            >
              <span className="checkout-button__content relative flex min-w-0 flex-1 items-center gap-4 px-4 py-4">
                <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-white text-rose-700 shadow ring-1 ring-white/90">
                  <svg viewBox="0 0 200 150" className="h-11 w-11 -translate-y-1" fill="none" stroke="currentColor" strokeWidth="8" strokeLinecap="round" aria-hidden="true">
                    <path d="M 50 100 A 50 50 0 0 1 150 100" />
                    <line x1="100" y1="50" x2="100" y2="40" />
                    <circle cx="100" cy="35" r="5" fill="currentColor" />
                    <line x1="45" y1="100" x2="155" y2="100" />
                    <rect x="20" y="115" width="160" height="30" rx="15" ry="15" />
                  </svg>
                </span>
                <span className="flex min-w-0 flex-1 flex-col items-center leading-tight gap-2">
                  <span className="text-[0.88rem] font-black uppercase tracking-[0.22em] text-slate-950">
                    {t("customer.viewCart")}
                  </span>
                  <span className="h-px w-full max-w-[150px] bg-white/25" />
                  <span className="flex items-center gap-2 pt-1">
                    <span className="rounded-full bg-white/15 px-3 py-1 text-sm font-black tabular-nums text-slate-950 shadow-sm ring-1 ring-white/15">
                      {cart.reduce((a, b) => a + b.quantity, 0)}
                    </span>
                    <span className="truncate text-sm font-semibold text-slate-950/80">{t("customer.items")}</span>
                  </span>
                </span>
                <span className="checkout-total-badge shrink-0">
                  {formatRM(total)}
                </span>
              </span>
            </button>
          </div>
        )}
      </div>
      {/* ── OPTION SELECTION BOTTOM SHEET ─────────────────────────────── */}
      {optionSheetItem && (
        <div
          className="popup-backdrop fixed inset-0 z-[200] flex items-end justify-center"
          onClick={(e) => { if (e.target === e.currentTarget) setOptionSheetItem(null); }}
        >
          <div
            className="popup-surface w-full max-w-lg rounded-t-[32px] border border-white/60 overflow-hidden"
            style={{ boxShadow: "0 -8px 40px rgba(0,0,0,0.25)", maxHeight: "88dvh", display: "flex", flexDirection: "column" }}
          >
            {/* Sheet handle */}
            <div className="flex justify-center pt-3 pb-1 shrink-0">
              <div className="h-1.5 w-12 rounded-full bg-muted-foreground/30" />
            </div>

            {/* Header */}
            <div className="popup-frame-header shrink-0 px-5 py-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="font-1 text-xl font-bold leading-tight truncate">{optionSheetItem.name}</h2>
                  <p className="text-sm text-foreground/55 mt-0.5">
                    {t("customer.from")} <span className="font-semibold text-primary">{formatRM(getMenuItemPrice(optionSheetItem))}</span>
                    {Object.values(pendingSelections).some(s => s.size > 0) && (
                      <span className="text-foreground/40 ml-1">
                        + {formatRM(Object.entries(pendingSelections).reduce((sum, [gidStr, sel]) => {
                          const g = (optionSheetItem.option_groups ?? []).find(g => g.id === parseInt(gidStr));
                          if (!g) return sum;
                          return sum + [...sel].reduce((s, oid) => s + (g.options.find(o => o.id === oid)?.price_delta ?? 0), 0);
                        }, 0))}
                      </span>
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={t("ui.close")}
                  title={t("ui.close")}
                  onClick={() => setOptionSheetItem(null)}
                  className="p-2 rounded-full hover:bg-muted transition shrink-0"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            {/* Option groups - scrollable */}
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 space-y-5">
              {(optionSheetItem.option_groups ?? []).map(group => (
                <div key={group.id}>
                  <div className="flex items-center gap-2 mb-2">
                    <span className="font-semibold text-sm">{group.name}</span>
                    {group.is_required
                      ? <span className="text-[0.6rem] font-bold uppercase tracking-wide bg-primary/10 text-primary px-1.5 py-0.5 rounded-full">{t("customer.optionRequired")}</span>
                      : <span className="text-[0.6rem] font-medium text-muted-foreground">{t("customer.optionOptional")}</span>
                    }
                  </div>
                  <div className="space-y-2">
                    {group.options.map(opt => {
                      const selected = pendingSelections[group.id]?.has(opt.id) ?? false;
                      return (
                        <button
                          key={opt.id}
                          onClick={() => togglePendingOption(group.id, opt.id, group.is_multi_select)}
                          className={`w-full flex items-center justify-between px-4 py-3 rounded-2xl border-2 text-left transition-all active:scale-[0.98] ${
                            selected
                              ? "border-primary bg-primary/8 shadow-sm"
                              : "border-border bg-card hover:border-primary/40"
                          }`}
                        >
                          <div className="flex items-center gap-3">
                            <div className={`h-5 w-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors ${
                              selected ? "border-primary bg-primary" : "border-border"
                            }`}>
                              {selected && <Check className="h-3 w-3 text-white" strokeWidth={3} />}
                            </div>
                            <span className="text-sm font-medium">{opt.label}</span>
                          </div>
                          {opt.price_delta > 0 && (
                            <span className="text-sm font-semibold text-primary shrink-0 ml-2">+{formatRM(opt.price_delta)}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            {/* Footer */}
            <div className="px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3 border-t shrink-0">
              <button
                onClick={handleSheetConfirm}
                className="w-full rounded-2xl py-4 text-base font-bold text-white transition active:scale-[0.98]"
                style={{ background: "var(--gradient-hero)" }}
              >
                {t("customer.addToOrder")} · {formatRM(
                  getMenuItemPrice(optionSheetItem) + Object.entries(pendingSelections).reduce((sum, [gidStr, sel]) => {
                    const g = (optionSheetItem.option_groups ?? []).find(g => g.id === parseInt(gidStr));
                    if (!g) return sum;
                    return sum + [...sel].reduce((s, oid) => s + (g.options.find(o => o.id === oid)?.price_delta ?? 0), 0);
                  }, 0)
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const getCustomerHelpSections = (t: TFunction): HelpSection[] => [
  createHelpSection(t, "customer-start", "guide.customer.start"),
  createHelpSection(t, "customer-browse", "guide.customer.browse"),
  createHelpSection(t, "customer-recommendations", "guide.customer.recommendations"),
  createHelpSection(t, "customer-options", "guide.customer.options"),
  createHelpSection(t, "customer-order", "guide.customer.order"),
  createHelpSection(t, "customer-status", "guide.customer.status"),
  createHelpSection(t, "customer-call-staff", "guide.customer.callStaff"),
  createHelpSection(t, "customer-feedback", "guide.customer.feedback"),
  createHelpSection(t, "customer-settings", "guide.customer.settings"),
];

