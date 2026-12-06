import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { fetchMenu, setPaymentMenuItemAvailability, type MenuItem } from "@/lib/api";
import { safeConsoleError } from "@/lib/safeConsole";
import { useWebSocket } from "@/lib/useWebSocket";

interface MenuAvailabilityDialogProps {
  qrCode: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  notify: (kind: "success" | "error", text: string) => void;
}

export const MenuAvailabilityDialog = ({
  qrCode,
  open,
  onOpenChange,
  notify,
}: MenuAvailabilityDialogProps) => {
  const { t } = useTranslation();
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [search, setSearch] = useState("");
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | null>(null);
  const [savingItemIds, setSavingItemIds] = useState<Set<number>>(() => new Set());
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);

  const refreshMenu = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      setMenuItems(await fetchMenu(true));
    } catch (error) {
      safeConsoleError("Failed to load menu availability", error);
      setLoadError(true);
      notify("error", t("payment.availabilityLoadFailed"));
    } finally {
      setLoading(false);
    }
  }, [notify, t]);

  useEffect(() => {
    if (!open) return;
    setSearch("");
    setSelectedCategoryId(null);
    void refreshMenu();
  }, [open, refreshMenu]);

  const handleMenuUpdate = useCallback(() => {
    if (open) void refreshMenu();
  }, [open, refreshMenu]);
  useWebSocket(["MENU_UPDATE"], handleMenuUpdate, "payment_counter", open);

  const categories = useMemo(() => {
    const byId = new Map<number, string>();
    for (const item of menuItems) {
      if (item.category_id > 0 && item.category_name) {
        byId.set(item.category_id, item.category_name);
      }
    }
    return [...byId.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [menuItems]);

  const filteredItems = useMemo(() => {
    const normalizedSearch = search.trim().toLocaleLowerCase();
    return menuItems.filter((item) => {
      if (selectedCategoryId !== null && item.category_id !== selectedCategoryId) return false;
      if (!normalizedSearch) return true;
      return `${item.name} ${item.category_name}`.toLocaleLowerCase().includes(normalizedSearch);
    });
  }, [menuItems, search, selectedCategoryId]);

  const soldOutCount = menuItems.filter((item) => !item.is_available).length;

  const handleAvailabilityChange = async (item: MenuItem, isAvailable: boolean) => {
    setSavingItemIds((current) => new Set(current).add(item.id));
    try {
      const updated = await setPaymentMenuItemAvailability(qrCode, item.id, isAvailable);
      setMenuItems((current) => current.map((menuItem) => (
        menuItem.id === updated.id
          ? { ...menuItem, is_available: updated.is_available, is_sold_out: !updated.is_available }
          : menuItem
      )));
      const status = t(updated.is_available ? "m.available" : "customer.soldOut");
      notify("success", t("payment.availabilitySaved", { itemName: item.name, status }));
    } catch (error) {
      safeConsoleError("Failed to update menu item availability", error);
      const message = error instanceof Error ? error.message : String(error);
      notify("error", t("payment.availabilitySaveFailed", { error: message }));
    } finally {
      setSavingItemIds((current) => {
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[85vh] max-h-[85vh] w-[85vw] max-w-none flex-col gap-0 overflow-hidden rounded-3xl border-emerald-100 bg-gradient-to-br from-emerald-50 via-white to-sky-50 p-0 shadow-2xl">
        <div className="border-b border-emerald-100 bg-white/80">
          <div className="px-4 pt-3 sm:px-6">
            <DialogHeader className="space-y-0">
              <DialogTitle className="pr-12 text-sm font-bold leading-snug text-slate-900 sm:text-base">
                {t("payment.menuAvailability")}
                {" - "}
                <span className="font-normal text-slate-600">
                  {t("payment.menuAvailabilityDesc")} {t("payment.availabilityAutoSaveHint")}
                </span>
              </DialogTitle>
              <DialogDescription className="sr-only">
                {t("payment.menuAvailabilityDesc")} {t("payment.availabilityAutoSaveHint")}
              </DialogDescription>
            </DialogHeader>
          </div>
          <div className="flex items-center gap-2 px-4 py-2 sm:px-6" aria-live="polite">
            <Badge variant="secondary">{menuItems.length - soldOutCount} {t("m.available")}</Badge>
            <Badge variant="destructive">{soldOutCount} {t("customer.soldOut")}</Badge>
          </div>
        </div>

        <div className="space-y-2 border-b border-slate-100 bg-white/65 px-4 py-3 sm:px-6">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <Input
              autoFocus
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("payment.availabilitySearchPlaceholder")}
              aria-label={t("payment.availabilitySearchPlaceholder")}
              className="h-10 rounded-xl border-slate-200 bg-white pl-10 shadow-sm"
            />
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1" aria-label={t("m.allCategories")}>
            <Button
              type="button"
              size="sm"
              variant={selectedCategoryId === null ? "default" : "outline"}
              className="shrink-0 rounded-full"
              onClick={() => setSelectedCategoryId(null)}
            >
              {t("m.allCategories")}
            </Button>
            {categories.map((category) => (
              <Button
                key={category.id}
                type="button"
                size="sm"
                variant={selectedCategoryId === category.id ? "default" : "outline"}
                className="shrink-0 rounded-full"
                onClick={() => setSelectedCategoryId(category.id)}
              >
                {category.name}
              </Button>
            ))}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          {loading && menuItems.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500" role="status">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t("common.loading")}
            </div>
          ) : loadError && menuItems.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-10 text-center">
              <p className="text-sm text-slate-600">{t("payment.availabilityLoadFailed")}</p>
              <Button type="button" variant="outline" onClick={() => void refreshMenu()}>
                {t("customer.retry")}
              </Button>
            </div>
          ) : filteredItems.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-500">
              {t("payment.noMenuItemsFound")}
            </p>
          ) : (
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {filteredItems.map((item) => {
                const isSoldOut = !item.is_available;
                const nextStatus = t(isSoldOut ? "m.available" : "customer.soldOut");
                const saving = savingItemIds.has(item.id);
                return (
                  <li
                    key={item.id}
                    className={`flex min-h-[4.75rem] items-center gap-3 rounded-2xl border px-3 py-2.5 shadow-sm transition-colors sm:gap-4 sm:px-4 ${
                      isSoldOut
                        ? "border-rose-200 bg-rose-50/75"
                        : "border-emerald-100 bg-white/90 hover:border-emerald-200"
                    }`}
                  >
                    {item.image_url ? (
                      <img
                        src={item.image_url}
                        alt=""
                        className="h-12 w-12 shrink-0 rounded-xl bg-slate-100 object-cover"
                      />
                    ) : (
                      <div className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-emerald-100 text-lg font-bold text-emerald-800" aria-hidden="true">
                        {item.name.trim().charAt(0).toLocaleUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="whitespace-normal break-words font-semibold leading-snug text-slate-900">{item.name}</p>
                      <p className="truncate text-xs text-slate-500">{item.category_name}</p>
                    </div>
                    <Badge
                      variant={isSoldOut ? "destructive" : "secondary"}
                      className="hidden shrink-0 xl:inline-flex"
                    >
                      {isSoldOut ? t("customer.soldOut") : t("m.available")}
                    </Badge>
                    <div className="flex shrink-0 items-center gap-2">
                      {saving && <Loader2 className="h-4 w-4 animate-spin text-slate-500" aria-hidden="true" />}
                      <Switch
                        checked={isSoldOut}
                        disabled={saving}
                        aria-label={t("payment.availabilityToggleLabel", {
                          itemName: item.name,
                          status: nextStatus,
                        })}
                        onCheckedChange={(soldOut) => {
                          void handleAvailabilityChange(item, !soldOut);
                        }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};
