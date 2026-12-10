import { useTranslation } from "react-i18next";
import { useState, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent } from "@/components/ui/card";
import { CardSkeleton, MenuItemSkeleton } from "@/components/ui/LoadingSkeletons";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  DndContext, closestCenter, KeyboardSensor, PointerSensor,
  useSensor, useSensors, type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy,
  useSortable, arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  fetchMenu, fetchCategories,
  createMenuItem, updateMenuItem, deleteMenuItem, uploadMenuItemImage, deleteMenuItemImage, createPattern,
  fetchPatterns, uploadMenuItemPatternImage,
  fetchRepoSections, createRepoSection, updateRepoSection, deleteRepoSection, uploadRepoImage, deleteRepoImage, assignMenuItemRepoImage,
  createCategory, updateCategory, deleteCategory, reorderCategories,
  fetchAllModifierGroups, fetchItemModifiers,
  createGlobalModifierGroup, updateGlobalModifierGroup, deleteGlobalModifierGroup,
  createGlobalModifierOption, updateGlobalModifierOption, deleteGlobalModifierOption,
  assignModifierToItem, unassignModifierFromItem, setModifierDefault,
  fetchPromotionTemplates, createPromotionTemplate, deletePromotionTemplate, applyPromotionToAll,
  fetchSettings, updateSetting,
  type MenuItem, type MenuItemPayload, type Category, type Pattern, type RepoSection, type GlobalModifierGroup, type GlobalModifierOption, type PromotionTemplate,
} from "@/lib/api";
import {
  CUSTOMER_FEATURED_SECTIONS_SETTING_KEY,
  getDefaultCustomerFeaturedItemIds,
  normalizeCustomerFeaturedSections,
  selectCustomerFeaturedItems,
  type CustomerFeaturedSectionKey,
  type CustomerFeaturedSections,
} from "@/lib/customerFeaturedSections";
import {
  Plus, Edit2, Trash2, Tag, Star, Image as ImageIcon,
  RotateCw, FlipHorizontal, ZoomIn, ZoomOut, Layers,
  Check, AlertTriangle, Pencil, GripVertical, Settings2, X, ChevronDown, ChevronRight, ChevronUp,
} from "lucide-react";
import { toast } from "sonner";
import Cropper, { ReactCropperElement } from "react-cropper";
import "cropperjs/dist/cropper.css";
import { useWebSocket } from "@/lib/useWebSocket";
import { safeConsoleError } from "@/lib/safeConsole";
import { PatternRepositoryTab } from "./PatternRepositoryTab";
import { formatMYR } from "@/lib/currency";

export function CustomerFeaturedSectionsManager({
  items,
  menuLoading,
  settingsRefreshVersion = 0,
}: {
  items: MenuItem[];
  menuLoading: boolean;
  settingsRefreshVersion?: number;
}) {
  const { t } = useTranslation();
  const [storedSections, setStoredSections] = useState<unknown>();
  const [sections, setSections] = useState<CustomerFeaturedSections | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    fetchSettings()
      .then((settings) => {
        if (active) setStoredSections(settings[CUSTOMER_FEATURED_SECTIONS_SETTING_KEY]);
      })
      .catch((error) => {
        safeConsoleError("Failed to load customer featured sections", error);
        toast.error(t("m.customerSections.loadFailed", "Could not load customer page sections."));
      })
      .finally(() => {
        if (active) setSettingsLoaded(true);
      });
    return () => { active = false; };
  }, [t]);

  useEffect(() => {
    if (!settingsLoaded || menuLoading || sections) return;
    setSections(normalizeCustomerFeaturedSections(storedSections, items));
  }, [items, menuLoading, sections, settingsLoaded, storedSections]);

  useEffect(() => {
    if (settingsRefreshVersion === 0) return;
    let active = true;
    fetchSettings()
      .then((settings) => {
        if (!active) return;
        const stored = settings[CUSTOMER_FEATURED_SECTIONS_SETTING_KEY];
        setStoredSections(stored);
        if (!menuLoading) setSections(normalizeCustomerFeaturedSections(stored, items));
      })
      .catch((error) => {
        safeConsoleError("Failed to refresh customer featured sections", error);
        toast.error(t("m.customerSections.loadFailed", "Could not load customer page sections."));
      });
    return () => { active = false; };
  }, [items, menuLoading, settingsRefreshVersion, t]);

  const saveSections = async () => {
    if (!sections) return;
    setSaving(true);
    try {
      const sectionsToSave = { ...sections };
      for (const key of ["chef_favorites", "hot_deals", "recommended"] as const) {
        const section = sectionsToSave[key];
        if (section.visible && selectCustomerFeaturedItems(items, section).length === 0) {
          const suggestedItemIds = getDefaultCustomerFeaturedItemIds(key, items);
          if (suggestedItemIds.length > 0) {
            sectionsToSave[key] = { ...section, item_ids: suggestedItemIds };
          }
        }
      }
      setSections(sectionsToSave);
      await updateSetting(CUSTOMER_FEATURED_SECTIONS_SETTING_KEY, sectionsToSave);
      toast.success(t("m.customerSections.saved", "Customer page sections saved."));
    } catch (error) {
      safeConsoleError("Failed to save customer featured sections", error);
      toast.error(t("m.customerSections.saveFailed", "Could not save customer page sections."));
    } finally {
      setSaving(false);
    }
  };

  const updateSection = (key: CustomerFeaturedSectionKey, patch: Partial<CustomerFeaturedSections[CustomerFeaturedSectionKey]>) => {
    setSections((current) => {
      if (!current) return current;
      const updatedSection = { ...current[key], ...patch };
      if (patch.visible === true && selectCustomerFeaturedItems(items, updatedSection).length === 0) {
        const suggestedItemIds = getDefaultCustomerFeaturedItemIds(key, items);
        if (suggestedItemIds.length > 0) updatedSection.item_ids = suggestedItemIds;
      }
      return { ...current, [key]: updatedSection };
    });
  };

  const sectionDefinitions: Array<{ key: CustomerFeaturedSectionKey; title: string; description: string }> = [
    {
      key: "chef_favorites",
      title: t("m.customerSections.chefFavorites", "Chef's Favorites"),
      description: t("m.customerSections.chefFavoritesDesc", "Choose which items appear in the Chef's Favorites section."),
    },
    {
      key: "hot_deals",
      title: t("m.customerSections.hotDeals", "Today's Offers / Hot Deals"),
      description: t("m.customerSections.hotDealsDesc", "Choose which items appear in the Hot Deals section."),
    },
    {
      key: "recommended",
      title: t("m.customerSections.recommended", "Picked For You / Recommended"),
      description: t("m.customerSections.recommendedDesc", "Choose which items appear in the Recommended section."),
    },
  ];

  return (
    <section className="rounded-xl border bg-card p-5 shadow-sm space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold">{t("m.customerSections.title", "Customer home sections")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("m.customerSections.description", "Choose the items shown in each customer home section and switch each section on or off. Sold-out items are automatically hidden here but remain in the full menu.")}
          </p>
        </div>
        <Button onClick={() => void saveSections()} disabled={!sections || saving || menuLoading}>
          {saving ? t("m.saving", "Saving...") : t("m.save", "Save")}
        </Button>
      </div>

      {!sections ? (
        <p className="text-sm text-muted-foreground">{t("m.customerSections.loading", "Loading section settings...")}</p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          {sectionDefinitions.map(({ key, title, description }) => {
            const visible = sections[key].visible;
            const availableItemCount = selectCustomerFeaturedItems(items, sections[key]).length;
            const statusMessage = !visible
              ? t("m.customerSections.statusHidden", "This section is off and will not appear on the customer home page.")
              : availableItemCount === 0
                ? t("m.customerSections.statusEmpty", "This section is on, but none of its selected items are available. Sold-out or unavailable items are automatically hidden.")
                : t("m.customerSections.statusVisible", "This section is on and has available items selected.");

            return (
              <Card key={key}>
                <CardContent className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="font-semibold">{title}</h3>
                      <p className="mt-1 text-xs text-muted-foreground">{description}</p>
                    </div>
                    <Switch
                      checked={sections[key].visible}
                      onCheckedChange={(visible) => updateSection(key, { visible })}
                      aria-label={t("m.customerSections.toggleVisibility", "Show {{section}}", { section: title })}
                    />
                  </div>
                  <div className="max-h-64 space-y-1 overflow-y-auto rounded-md border p-2">
                    {items.length === 0 ? (
                      <p className="p-2 text-xs text-muted-foreground">{t("m.customerSections.noItems", "No menu items available.")}</p>
                    ) : items.map((item) => {
                      const selected = sections[key].item_ids.includes(item.id);
                      const unavailable = !item.is_available || item.is_sold_out === true;
                      return (
                        <label key={item.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted/60">
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={(event) => {
                              const itemIds = sections[key].item_ids;
                              updateSection(key, {
                                item_ids: event.currentTarget.checked
                                  ? [...itemIds, item.id]
                                  : itemIds.filter((id) => id !== item.id),
                              });
                            }}
                          />
                          <span className="min-w-0 flex-1 truncate">{item.name}</span>
                          {unavailable && (
                            <span className="shrink-0 text-[0.65rem] font-medium text-destructive">
                              {t("m.markSoldOut", "Sold out")}
                            </span>
                          )}
                        </label>
                      );
                    })}
                  </div>
                  <p role="status" className="text-xs text-muted-foreground">
                    {statusMessage}
                  </p>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </section>
  );
}

// ───────────────────────────────────────────────────────────────────────────────
// VariationsEditor — Global modifier tag library
// Applied groups show as full editable cards; the rest show as clickable chips.
// Long-press on any chip reveals a global-delete button for that group.
// ───────────────────────────────────────────────────────────────────────────────

function VariationsEditor({ itemId }: { itemId: number }) {
  const { t } = useTranslation();
  // All global modifier groups (from DB)
  const [allGroups, setAllGroups] = useState<GlobalModifierGroup[]>([]);
  // The subset currently assigned to this item (from DB)
  const [assignedGroupIds, setAssignedGroupIds] = useState<Set<number>>(new Set());
  // Per-item default option: groupId -> optionId | null
  const [defaults, setDefaults] = useState<Record<number, number | null>>({});
  const [loading, setLoading] = useState(true);

  // Which chip is "long-pressed" (shows delete button)
  const [longPressedId, setLongPressedId] = useState<number | null>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Inline editing states for options within an applied group
  const [addingOptionGroupId, setAddingOptionGroupId] = useState<number | null>(null);
  const [newOptionLabel, setNewOptionLabel] = useState("");
  const [newOptionDelta, setNewOptionDelta] = useState("0");
  const [editingOptionId, setEditingOptionId] = useState<number | null>(null);
  const [editOptionLabel, setEditOptionLabel] = useState("");
  const [editOptionDelta, setEditOptionDelta] = useState("0");

  // Inline group rename
  const [renamingGroupId, setRenamingGroupId] = useState<number | null>(null);
  const [renameValue, setRenameValue] = useState("");

  // Create-new-group form
  const [showNewGroupForm, setShowNewGroupForm] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupRequired, setNewGroupRequired] = useState(true);
  const [newGroupMulti, setNewGroupMulti] = useState(false);

  useEffect(() => { load(); }, [itemId]);

  const load = async () => {
    setLoading(true);
    try {
      const [all, assigned] = await Promise.all([
        fetchAllModifierGroups(),
        fetchItemModifiers(itemId),
      ]);
      setAllGroups(all);
      setAssignedGroupIds(new Set(assigned.map(g => g.id)));
      const defs: Record<number, number | null> = {};
      assigned.forEach(g => { defs[g.id] = g.default_option_id ?? null; });
      setDefaults(defs);
    } catch { /* non-critical */ }
    finally { setLoading(false); }
  };

  // ── Chip long-press handlers ───────────────────────────────────────────────
  const handleChipPointerDown = (id: number) => {
    longPressTimer.current = setTimeout(() => setLongPressedId(id), 600);
  };
  const handleChipPointerUp = () => {
    if (longPressTimer.current) clearTimeout(longPressTimer.current);
  };

  // ── Assign / unassign ─────────────────────────────────────────────────────
  const handleToggleAssignment = async (group: GlobalModifierGroup) => {
    if (longPressedId === group.id) { setLongPressedId(null); return; } // was long-pressing
    const isAssigned = assignedGroupIds.has(group.id);
    try {
      if (isAssigned) {
        await unassignModifierFromItem(itemId, group.id);
        setAssignedGroupIds(p => { const s = new Set(p); s.delete(group.id); return s; });
        setDefaults(p => { const d = { ...p }; delete d[group.id]; return d; });
      } else {
        await assignModifierToItem(itemId, group.id);
        setAssignedGroupIds(p => new Set([...p, group.id]));
        setDefaults(p => ({ ...p, [group.id]: null }));
      }
    } catch { toast.error(t("m.modifier.assignmentFailed")); }
  };

  // ── Default option ────────────────────────────────────────────────────────
  const handleSetDefault = async (groupId: number, optionId: number) => {
    const current = defaults[groupId];
    const next = current === optionId ? null : optionId; // toggle off if already default
    try {
      await setModifierDefault(itemId, groupId, next);
      setDefaults(p => ({ ...p, [groupId]: next }));
    } catch { toast.error(t("m.modifier.defaultFailed")); }
  };

  // ── Global group toggle flags ──────────────────────────────────────────────
  const handleToggleRequired = async (group: GlobalModifierGroup) => {
    const v = !group.is_required;
    try {
      await updateGlobalModifierGroup(group.id, { is_required: v });
      setAllGroups(p => p.map(g => g.id === group.id ? { ...g, is_required: v } : g));
    } catch { toast.error(t("m.modifier.updateFailed")); }
  };
  const handleToggleMulti = async (group: GlobalModifierGroup) => {
    const v = !group.is_multi_select;
    try {
      await updateGlobalModifierGroup(group.id, { is_multi_select: v });
      setAllGroups(p => p.map(g => g.id === group.id ? { ...g, is_multi_select: v } : g));
    } catch { toast.error(t("m.modifier.updateFailed")); }
  };

  // ── Rename group ──────────────────────────────────────────────────────────
  const handleRenameGroup = async (groupId: number) => {
    if (!renameValue.trim()) return;
    try {
      await updateGlobalModifierGroup(groupId, { name: renameValue.trim() });
      setAllGroups(p => p.map(g => g.id === groupId ? { ...g, name: renameValue.trim() } : g));
      setRenamingGroupId(null);
    } catch { toast.error(t("m.modifier.renameFailed")); }
  };

  // ── Global delete (from chip long-press) ─────────────────────────────────
  const handleGlobalDelete = async (groupId: number) => {
    toast(t("m.modifier.deleteGlobalConfirmation"), {
      action: {
        label: t("m.delete"),
        onClick: async () => {
          try {
            await deleteGlobalModifierGroup(groupId);
            setAllGroups(p => p.filter(g => g.id !== groupId));
            setAssignedGroupIds(p => { const s = new Set(p); s.delete(groupId); return s; });
            setLongPressedId(null);
            toast.success(t("m.modifier.deletedGlobally"));
          } catch { toast.error(t("m.modifier.deleteFailed")); }
        },
      },
    });
  };

  // ── Options CRUD ──────────────────────────────────────────────────────────
  const handleCreateOption = async (groupId: number) => {
    if (!newOptionLabel.trim()) return;
    try {
      const opt = await createGlobalModifierOption(groupId, { label: newOptionLabel.trim(), price_delta: parseFloat(newOptionDelta) || 0 });
      setAllGroups(p => p.map(g => g.id === groupId ? { ...g, options: [...g.options, opt] } : g));
      setNewOptionLabel(""); setNewOptionDelta("0"); setAddingOptionGroupId(null);
    } catch { toast.error(t("m.modifier.addOptionFailed")); }
  };
  const handleUpdateOption = async (optionId: number, groupId: number) => {
    try {
      await updateGlobalModifierOption(optionId, { label: editOptionLabel.trim(), price_delta: parseFloat(editOptionDelta) || 0 });
      setAllGroups(p => p.map(g => g.id === groupId ? {
        ...g, options: g.options.map(o => o.id === optionId ? { ...o, label: editOptionLabel.trim(), price_delta: parseFloat(editOptionDelta) || 0 } : o)
      } : g));
      setEditingOptionId(null);
    } catch { toast.error(t("m.modifier.updateOptionFailed")); }
  };
  const handleDeleteOption = async (optionId: number, groupId: number) => {
    try {
      await deleteGlobalModifierOption(optionId);
      setAllGroups(p => p.map(g => g.id === groupId ? { ...g, options: g.options.filter(o => o.id !== optionId) } : g));
      // Clear default if it was this option
      if (defaults[groupId] === optionId) {
        await setModifierDefault(itemId, groupId, null).catch(() => null);
        setDefaults(p => ({ ...p, [groupId]: null }));
      }
    } catch { toast.error(t("m.modifier.deleteOptionFailed")); }
  };

  // ── Create new global group ───────────────────────────────────────────────
  const handleCreateGlobalGroup = async () => {
    if (!newGroupName.trim()) return;
    try {
      const g = await createGlobalModifierGroup({ name: newGroupName.trim(), is_required: newGroupRequired, is_multi_select: newGroupMulti });
      // Immediately assign it to this item too
      await assignModifierToItem(itemId, g.id);
      setAllGroups(p => [...p, g]);
      setAssignedGroupIds(p => new Set([...p, g.id]));
      setDefaults(p => ({ ...p, [g.id]: null }));
      setNewGroupName(""); setShowNewGroupForm(false);
      toast.success(t("m.modifier.createdAndApplied", { name: g.name }));
    } catch (error: unknown) {
      const alreadyExists = error instanceof Error && error.message.includes("already exists");
      safeConsoleError("Failed to create global modifier group", error);
      toast.error(alreadyExists ? t("m.modifier.nameAlreadyExists") : t("m.modifier.createFailed"));
    }
  };

  if (loading) return (
    <div className="space-y-3 py-2">
      <Skeleton className="h-10 w-full rounded-lg" />
      <Skeleton className="h-10 w-full rounded-lg" />
      <Skeleton className="h-10 w-full rounded-lg" />
    </div>
  );

  const assignedGroups = allGroups.filter(g => assignedGroupIds.has(g.id));
  const libraryGroups  = allGroups.filter(g => !assignedGroupIds.has(g.id));

  return (
    <div className="space-y-4" onClick={() => { if (longPressedId !== null) setLongPressedId(null); }}>

      {/* ── Applied groups ─────────────────────────────────────────────── */}
      {assignedGroups.length === 0 && (
        <p className="text-sm text-muted-foreground italic py-1">{t("m.modifier.noneApplied")}</p>
      )}

      {assignedGroups.map(group => (
        <div key={group.id} className="border rounded-xl overflow-hidden bg-card shadow-sm">
          {/* Header row */}
          <div className="flex items-center gap-2 px-3 py-2 bg-muted/30 border-b">
            {renamingGroupId === group.id ? (
              <div className="flex flex-1 gap-2 items-center">
                <Input autoFocus value={renameValue} onChange={e => setRenameValue(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleRenameGroup(group.id); } if (e.key === 'Escape') setRenamingGroupId(null); }}
                  className="h-7 text-sm" />
                <Button size="sm" className="h-7 px-2" onClick={() => handleRenameGroup(group.id)}><Check className="h-3.5 w-3.5" /></Button>
                <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setRenamingGroupId(null)}><X className="h-3.5 w-3.5" /></Button>
              </div>
            ) : (
              <span className="font-semibold text-sm flex-1 truncate">{group.name}</span>
            )}
            <div className="flex items-center gap-1 shrink-0">
              {/* Required / Optional toggle */}
              <button onClick={() => handleToggleRequired(group)}
                className={`text-[0.62rem] px-1.5 py-0.5 rounded-full font-medium border transition-colors ${
                  group.is_required ? "bg-primary/10 text-primary border-primary/30" : "bg-muted text-muted-foreground border-border"}`}>
                {group.is_required ? t("m.modifier.required") : t("m.modifier.optional")}
              </button>
              {/* Multi / Single toggle */}
              <button onClick={() => handleToggleMulti(group)}
                className={`text-[0.62rem] px-1.5 py-0.5 rounded-full font-medium border transition-colors ${
                  group.is_multi_select ? "bg-accent/20 text-accent-foreground border-accent/40" : "bg-muted text-muted-foreground border-border"}`}>
                {group.is_multi_select ? t("m.modifier.multi") : t("m.modifier.single")}
              </button>
              {/* Rename */}
              {renamingGroupId !== group.id && (
                <Button variant="ghost" size="sm" className="h-6 w-6 p-0"
                  onClick={() => { setRenamingGroupId(group.id); setRenameValue(group.name); }}>
                  <Pencil className="h-3 w-3" />
                </Button>
              )}
              {/* Unassign from this item only */}
              <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-muted-foreground hover:text-destructive"
                title={t("m.modifier.removeFromItemTitle")}
                onClick={() => handleToggleAssignment(group)}>
                <X className="h-3 w-3" />
              </Button>
            </div>
          </div>

          {/* Options */}
          <div className="px-3 py-2 space-y-1.5">
            {group.options.length === 0 && (
              <p className="text-xs text-muted-foreground italic">{t("m.modifier.noOptions")}</p>
            )}
            {group.options.map(opt => (
              <div key={opt.id} className="flex items-center gap-2 py-0.5">
                {editingOptionId === opt.id ? (
                  <>
                    <Input autoFocus value={editOptionLabel} onChange={e => setEditOptionLabel(e.target.value)}
                      placeholder={t("m.modifier.optionLabel")} className="h-7 text-sm flex-1" />
                    <Input type="number" step="0.01" value={editOptionDelta}
                      onChange={e => setEditOptionDelta(e.target.value)}
                      placeholder={t("m.modifier.priceDeltaPlaceholder")} className="h-7 text-sm w-20" />
                    <Button size="sm" className="h-7 px-2" onClick={() => handleUpdateOption(opt.id, group.id)}><Check className="h-3.5 w-3.5" /></Button>
                    <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setEditingOptionId(null)}><X className="h-3.5 w-3.5" /></Button>
                  </>
                ) : (
                  <>
                    {/* ★ Default star button */}
                    <button
                      title={defaults[group.id] === opt.id ? t("m.modifier.removeDefaultTitle") : t("m.modifier.setDefaultTitle")}
                      onClick={() => handleSetDefault(group.id, opt.id)}
                      className={`shrink-0 transition-colors ${ defaults[group.id] === opt.id ? "text-amber-400" : "text-muted-foreground/40 hover:text-amber-300" }`}>
                      <Star className="h-3.5 w-3.5 fill-current" />
                    </button>
                    <span className="text-sm flex-1 truncate">{opt.label}</span>
                    <span className={`text-xs font-medium shrink-0 ${ opt.price_delta > 0 ? "text-emerald-600" : "text-muted-foreground" }`}>
                      {opt.price_delta > 0 ? `+${formatMYR(opt.price_delta)}` : t("m.modifier.free")}
                    </span>
                    <Button variant="ghost" size="sm" className="h-6 w-6 p-0"
                      onClick={() => { setEditingOptionId(opt.id); setEditOptionLabel(opt.label); setEditOptionDelta(String(opt.price_delta)); }}>
                      <Pencil className="h-3 w-3" />
                    </Button>
                    <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-destructive"
                      onClick={() => handleDeleteOption(opt.id, group.id)}>
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </>
                )}
              </div>
            ))}

            {/* Add option inline */}
            {addingOptionGroupId === group.id ? (
              <div className="flex gap-2 mt-2 flex-wrap">
                <Input autoFocus placeholder={t("m.modifier.optionLabelExample")} value={newOptionLabel}
                  onChange={e => setNewOptionLabel(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleCreateOption(group.id); } if (e.key === 'Escape') setAddingOptionGroupId(null); }}
                  className="h-7 text-sm flex-1 min-w-[120px]" />
                <Input type="number" step="0.01" placeholder={t("m.modifier.priceDeltaPlaceholder")} value={newOptionDelta}
                  onChange={e => setNewOptionDelta(e.target.value)}
                  className="h-7 text-sm w-20" />
                <Button size="sm" className="h-7" onClick={() => handleCreateOption(group.id)} disabled={!newOptionLabel.trim()}>{t("m.modifier.add")}</Button>
                <Button size="sm" variant="ghost" className="h-7" onClick={() => setAddingOptionGroupId(null)}>{t("m.cancel")}</Button>
              </div>
            ) : (
              <button className="text-xs text-primary flex items-center gap-1 mt-1 hover:underline"
                onClick={() => { setAddingOptionGroupId(group.id); setNewOptionLabel(""); setNewOptionDelta("0"); }}>
                <Plus className="h-3 w-3" /> {t("m.modifier.addOption")}
              </button>
            )}
          </div>
        </div>
      ))}

      {/* ── Library tag strip ──────────────────────────────────────────────── */}
      {(libraryGroups.length > 0 || showNewGroupForm) && (
        <div>
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
            {t("m.modifier.library")}
          </p>
          <div className="flex flex-wrap gap-2">
            {libraryGroups.map(group => (
              <div key={group.id} className="relative">
                <button
                  onPointerDown={() => handleChipPointerDown(group.id)}
                  onPointerUp={handleChipPointerUp}
                  onPointerLeave={handleChipPointerUp}
                  onClick={() => handleToggleAssignment(group)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold border transition-all select-none ${
                    longPressedId === group.id
                      ? "border-destructive bg-destructive/10 text-destructive"
                      : "border-border bg-muted/60 text-foreground/70 hover:border-primary hover:text-primary"
                  }`}>
                  <Plus className="h-3 w-3 shrink-0" />
                  {group.name}
                  <span className="text-[0.58rem] text-muted-foreground">{t("m.modifier.optionCount", { count: group.options.length })}</span>
                </button>
                {/* Global delete button (shown on long-press) */}
                {longPressedId === group.id && (
                  <button
                    onClick={e => { e.stopPropagation(); handleGlobalDelete(group.id); }}
                    className="absolute -top-2 -right-2 h-5 w-5 rounded-full bg-destructive text-white flex items-center justify-center shadow-md z-10 hover:bg-red-700"
                    title={t("m.modifier.deleteGloballyTitle")}>
                    <Trash2 className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Create new global group ────────────────────────────────────────── */}
      {showNewGroupForm ? (
        <div className="border rounded-xl p-3 space-y-2 bg-accent/5">
          <p className="text-xs font-semibold text-muted-foreground">{t("m.modifier.newGroupDescription")}</p>
          <Input autoFocus placeholder={t("m.modifier.groupNameExample")}
            value={newGroupName} onChange={e => setNewGroupName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleCreateGlobalGroup(); } if (e.key === 'Escape') setShowNewGroupForm(false); }}
            className="h-8" />
          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
              <input type="checkbox" checked={newGroupRequired} onChange={e => setNewGroupRequired(e.target.checked)} className="accent-primary" />
              {t("m.modifier.requiredCustomerChoice")}
            </label>
            <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
              <input type="checkbox" checked={newGroupMulti} onChange={e => setNewGroupMulti(e.target.checked)} className="accent-primary" />
              {t("m.modifier.allowMultiple")}
            </label>
          </div>
          <div className="flex gap-2">
            <Button size="sm" onClick={handleCreateGlobalGroup} disabled={!newGroupName.trim()}>{t("m.modifier.createAndApply")}</Button>
            <Button size="sm" variant="ghost" onClick={() => { setShowNewGroupForm(false); setNewGroupName(""); }}>{t("m.cancel")}</Button>
          </div>
        </div>
      ) : (
        <Button size="sm" variant="outline" className="gap-1.5 w-full mt-1"
          onClick={() => setShowNewGroupForm(true)}>
          <Plus className="h-4 w-4" /> {t("m.modifier.createNew")}
        </Button>
      )}
    </div>
  );
}


// ─────────────────────────────────────────────────────────────────────────────
// SortableCategoryRow — each row in the Sections list; the element itself moves
// ─────────────────────────────────────────────────────────────────────────────

interface SortableRowProps {
  cat: Category;
  items: MenuItem[];
  categories: Category[];
  isRenaming: boolean;
  renameValue: string;
  isOpen: boolean;
  assignDraft: Record<number, Set<number>>;
  assignSaving: number | null;
  onRenameStart: (cat: Category) => void;
  onRenameChange: (v: string) => void;
  onRenameConfirm: (id: number) => void;
  onRenameCancel: () => void;
  onDeleteRequest: (cat: Category) => void;
  onToggleOpen: (id: number, open: boolean) => void;
  onItemToggle: (catId: number, itemId: number) => void;
  onSaveAssignments: (catId: number) => void;
}

function SortableCategoryRow({
  cat, items, categories, isRenaming, renameValue, isOpen,
  assignDraft, assignSaving, onRenameStart, onRenameChange, onRenameConfirm,
  onRenameCancel, onDeleteRequest, onToggleOpen, onItemToggle, onSaveAssignments,
}: SortableRowProps) {
  const { t } = useTranslation();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: cat.id });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition: transition ?? "transform 200ms ease",
    zIndex: isDragging ? 50 : undefined,
    position: "relative",
  };

  const catItems = items.filter(i => i.category_id === cat.id);
  const draft = assignDraft[cat.id];

  return (
    <div ref={setNodeRef} style={style}
      className={`border-b last:border-0 ${isDragging ? "shadow-xl bg-card rounded-xl ring-2 ring-primary/30" : ""}`}>
      <div className="flex items-center gap-2 px-4 py-1">
        {/* Drag grip */}
        <button
          {...attributes} {...listeners}
          className="cursor-grab active:cursor-grabbing p-1.5 rounded hover:bg-muted text-muted-foreground touch-none shrink-0"
          aria-label={t("m.category.dragToReorder")}
        >
          <GripVertical className="h-4 w-4" />
        </button>

        {/* Name / rename */}
        <div className="flex-1 min-w-0">
          {isRenaming ? (
            <div className="flex gap-2 items-center py-1">
              <Input autoFocus value={renameValue} onChange={e => onRenameChange(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); onRenameConfirm(cat.id); } if (e.key === "Escape") onRenameCancel(); }}
                className="h-7 text-sm max-w-[200px]" />
              <Button size="sm" className="h-7 px-3" onClick={() => onRenameConfirm(cat.id)}><Check className="h-3.5 w-3.5" /></Button>
              <Button size="sm" variant="ghost" className="h-7 px-2" onClick={onRenameCancel}>{t("m.cancel")}</Button>
            </div>
          ) : (
            <button
              className="flex items-center gap-3 w-full text-left py-3 group"
              onClick={() => onToggleOpen(cat.id, !isOpen)}
            >
              <span className="font-semibold truncate">{cat.name}</span>
              <span className="text-xs bg-muted text-muted-foreground px-2 py-0.5 rounded-full shrink-0">{t("m.category.itemCount", { count: catItems.length })}</span>
              {isOpen
                ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground ml-auto shrink-0" />
                : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground ml-auto shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />}
            </button>
          )}
        </div>

        {/* Action buttons */}
        {!isRenaming && (
          <div className="flex gap-1 shrink-0 ml-2">
            <Button variant="ghost" size="sm" className="h-8 w-8 p-0 text-muted-foreground hover:text-foreground"
              onClick={() => onRenameStart(cat)} title={t("m.category.rename")}>
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            <Button variant="ghost" size="sm" className="h-8 w-8 p-0 text-red-500 hover:text-red-700 hover:bg-red-50"
              onClick={() => onDeleteRequest(cat)} title={t("m.category.deleteSection")}>
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}
      </div>

      {/* Item assignment panel */}
      {isOpen && !isRenaming && (
        <div className="px-6 pb-5 pt-2 border-t bg-muted/20 animate-in fade-in slide-in-from-top-1 duration-150">
          <p className="text-xs text-muted-foreground mb-3">
            {t("m.category.assignmentHelp")}
          </p>
          {items.length === 0 ? (
            <p className="text-sm text-muted-foreground italic">{t("m.noMenuItemsYet")}</p>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-64 overflow-y-auto pr-1">
                {[...items].sort((a, b) => a.name.localeCompare(b.name)).map(item => {
                  const checked = draft ? draft.has(item.id) : item.category_id === cat.id;
                  return (
                    <label key={item.id}
                      className={`flex items-center gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-all select-none text-start ${
                        checked ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40"}`}>
                      <input type="checkbox" className="accent-primary h-4 w-4 shrink-0" checked={checked}
                        onChange={() => onItemToggle(cat.id, item.id)} />
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate">{item.name}</p>
                        <p className="text-[0.68rem] text-muted-foreground truncate">
                          {item.category_id !== cat.id
                            ? t("m.category.inSection", { section: categories.find(c => c.id === item.category_id)?.name ?? "?" })
                            : t("m.category.inThisSection")}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>
              <Button className="mt-4" size="sm" disabled={assignSaving === cat.id}
                onClick={() => onSaveAssignments(cat.id)}>
                {assignSaving === cat.id ? t("m.saving") : t("m.category.saveAssignments")}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// MenuTab — main component
// ─────────────────────────────────────────────────────────────────────────────

export function MenuTab() {
  const { t, i18n } = useTranslation();
  const [items, setItems] = useState<MenuItem[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");

  // ── Item dialog
  const [editingItem, setEditingItem] = useState<Partial<MenuItem> | null>(null);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [savingItem, setSavingItem] = useState(false);
  const [removingItemImage, setRemovingItemImage] = useState(false);
  const [variationsTab, setVariationsTab] = useState(false);
  const cropperRef = useRef<ReactCropperElement>(null);
  const patternInputRef = useRef<HTMLInputElement | null>(null);
  const [patterns, setPatterns] = useState<Pattern[]>([]);
  const [repoSections, setRepoSections] = useState<RepoSection[]>([]);
  const [showRepoRepository, setShowRepoRepository] = useState(false);
  const [repoRepositoryTab, setRepoRepositoryTab] = useState<"pattern" | "image">("pattern");
  const [newRepoSectionName, setNewRepoSectionName] = useState("");
  const [newRepoSectionMaxBytes, setNewRepoSectionMaxBytes] = useState("100");
  const [repoSectionLoading, setRepoSectionLoading] = useState(false);
  const [repoSectionSaveLoading, setRepoSectionSaveLoading] = useState(false);
  const [repoSectionDeleteLoading, setRepoSectionDeleteLoading] = useState<number | null>(null);
  const [repoImageUploadingSection, setRepoImageUploadingSection] = useState<number | null>(null);
  const [repoImageDeletingId, setRepoImageDeletingId] = useState<number | null>(null);
  const [repoImageBulkDeleting, setRepoImageBulkDeleting] = useState(false);
  const [selectedRepoImageIds, setSelectedRepoImageIds] = useState<Set<number>>(new Set());
  const [editingRepoSectionId, setEditingRepoSectionId] = useState<number | null>(null);
  const [editingRepoSectionName, setEditingRepoSectionName] = useState("");
  const [editingRepoSectionMaxBytes, setEditingRepoSectionMaxBytes] = useState("100");

  // ── Promotion Templates state and handlers
  const [promoTemplates, setPromoTemplates] = useState<PromotionTemplate[]>([]);

  const loadPromoTemplates = async () => {
    try {
      const data = await fetchPromotionTemplates();
      setPromoTemplates(data || []);
    } catch {
      toast.error(t("m.promotionTemplate.loadFailed"));
    }
  };

  const handleSavePromoTemplate = async () => {
    if (!editingItem?.promo_label) {
      toast.error(t("m.promotionTemplate.labelRequired"));
      return;
    }
    try {
      const promo_label = editingItem.promo_label;
      const promo_affects_price = !!editingItem.promo_affects_price;
      const promo_discount_percent = editingItem.promo_discount_percent || null;

      if (promoTemplates.some(t => t.promo_label === promo_label && t.promo_affects_price === promo_affects_price && t.promo_discount_percent === promo_discount_percent)) {
        toast.info(t("m.promotionTemplate.exists"));
        return;
      }

      await createPromotionTemplate({ promo_label, promo_affects_price, promo_discount_percent });
      toast.success(t("m.promotionTemplate.saved"));
      loadPromoTemplates();
    } catch {
      toast.error(t("m.promotionTemplate.saveFailed"));
    }
  };

  const handleApplyPromoToAll = async (promo: Omit<PromotionTemplate, "id">) => {
    toast(t("m.promotionTemplate.applyAllConfirmation"), {
      action: {
        label: t("m.apply"),
        onClick: async () => {
          try {
            await applyPromotionToAll(promo);
            toast.success(t("m.promotionTemplate.appliedToAll"));
            loadData();
          } catch {
            toast.error(t("m.promotionTemplate.applyToAllFailed"));
          }
        },
      },
    });
  };

  const selectedPattern = patterns.find(p => p.id === editingItem?.pattern_id);
  const selectedPatternImage = editingItem?.pattern_image_url
    || selectedPattern?.image_url
    || editingItem?.default_pattern_image_url || null;
  const selectedRepoImage = repoSections.flatMap(section => section.images || []).find(image => image.id === editingItem?.repo_image_id) || null;
  const [newSectionName, setNewSectionName] = useState("");
  const [addingSection, setAddingSection] = useState(false);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deletingCategory, setDeletingCategory] = useState<Category | null>(null);
  const [openSection, setOpenSection] = useState<number | null>(null);
  const [assignDraft, setAssignDraft] = useState<Record<number, Set<number>>>({});
  const [assignSaving, setAssignSaving] = useState<number | null>(null);

  // ── DnD sensors
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const hasLoadedMenuDataRef = useRef(false);
  const [patternRefreshVersion, setPatternRefreshVersion] = useState(0);
  const [customerSectionsRefreshVersion, setCustomerSectionsRefreshVersion] = useState(0);

  useEffect(() => { loadData(); loadPatterns(); loadRepoSections(); loadPromoTemplates(); }, []);
  useWebSocket(["MENU_UPDATE", "MENU_ADMIN_UPDATE", "SETTINGS_UPDATE", "DATA_REFRESH", "CONNECTION_RESTORED"], (event) => {
    if (event.type === "SETTINGS_UPDATE") {
      const payload = event.payload as { key?: string };
      if (payload?.key === CUSTOMER_FEATURED_SECTIONS_SETTING_KEY) {
        setCustomerSectionsRefreshVersion((version) => version + 1);
      }
      return;
    }

    if (event.type === "DATA_REFRESH" || event.type === "CONNECTION_RESTORED") {
      setCustomerSectionsRefreshVersion((version) => version + 1);
    }

    if (event.type === "MENU_ADMIN_UPDATE") {
      void loadRepoSections();
      void loadPromoTemplates();
      return;
    }

    void loadData();
    const payload = event.payload as { reason?: string };
    const inventoryOnly =
      event.type === "MENU_UPDATE" &&
      (payload?.reason === "inventory" || payload?.reason === "order_inventory");
    if (!inventoryOnly) {
      void loadPatterns();
      void loadRepoSections();
      void loadPromoTemplates();
      setPatternRefreshVersion((version) => version + 1);
    }
  });

  const loadPatterns = async () => {
    try {
      const data = await fetchPatterns();
      setPatterns(data || []);
    } catch {
      toast.error(t("m.loadPatternsFailed"));
    }
  };

  const loadRepoSections = async () => {
    try {
      const data = await fetchRepoSections();
      setRepoSections(data || []);
    } catch {
      toast.error(t("m.repo.loadFailed"));
    }
  };

  const handleCreateRepoSection = async () => {
    if (!newRepoSectionName.trim()) return;
    setRepoSectionLoading(true);
    try {
      await createRepoSection(newRepoSectionName.trim(), (Number(newRepoSectionMaxBytes) || 100) * 1024);
      setNewRepoSectionName("");
      setNewRepoSectionMaxBytes("100");
      toast.success(t("m.repo.sectionCreated"));
      loadRepoSections();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "";
      safeConsoleError("Failed to create repository section", e);
      toast.error(msg.includes("409") ? t("m.repo.sectionNameExists") : t("m.repo.createSectionFailed", { error: t("m.unknown") }));
    } finally {
      setRepoSectionLoading(false);
    }
  };

  const handleUploadRepoImage = async (sectionId: number, file: File | null) => {
    if (!file) return;
    setRepoImageUploadingSection(sectionId);
    try {
      await uploadRepoImage(sectionId, file, file.name);
      toast.success(t("m.repo.imageUploaded"));
      loadRepoSections();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "";
      safeConsoleError("Failed to upload repository image", e);
      toast.error(msg.includes("413") ? t("m.repo.imageSizeExceeded") : t("m.repo.uploadImageFailed", { error: t("m.unknown") }));
    } finally {
      setRepoImageUploadingSection(null);
    }
  };

  const startEditRepoSection = (section: RepoSection) => {
    setEditingRepoSectionId(section.id);
    setEditingRepoSectionName(section.name);
    setEditingRepoSectionMaxBytes(String(Math.round(section.max_bytes / 1024)));
  };

  const cancelEditRepoSection = () => {
    setEditingRepoSectionId(null);
    setEditingRepoSectionName("");
    setEditingRepoSectionMaxBytes("102400");
  };

  const handleSaveRepoSection = async (sectionId: number) => {
    if (!editingRepoSectionName.trim()) return;
    setRepoSectionSaveLoading(true);
    try {
      await updateRepoSection(sectionId, {
        name: editingRepoSectionName.trim(),
        max_bytes: (Number(editingRepoSectionMaxBytes) || 100) * 1024,
      });
      toast.success(t("m.repo.sectionUpdated"));
      cancelEditRepoSection();
      loadRepoSections();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "";
      safeConsoleError("Failed to update repository section", e);
      toast.error(msg.includes("409") ? t("m.repo.sectionNameExists") : t("m.repo.updateSectionFailed", { error: t("m.unknown") }));
    } finally {
      setRepoSectionSaveLoading(false);
    }
  };

  const handleDeleteRepoSection = async (sectionId: number) => {
    toast(t("m.repo.deleteSectionConfirmation"), {
      action: {
        label: t("m.delete"),
        onClick: async () => {
          setRepoSectionDeleteLoading(sectionId);
          try {
            await deleteRepoSection(sectionId);
            toast.success(t("m.repo.sectionDeleted"));
            loadRepoSections();
          } catch {
            toast.error(t("m.repo.deleteSectionFailed"));
          } finally {
            setRepoSectionDeleteLoading(null);
          }
        },
      },
    });
  };

  const handleDeleteRepoImage = async (imageId: number) => {
    toast(t("m.repo.deleteImageConfirmation"), {
      action: {
        label: t("m.delete"),
        onClick: async () => {
          setRepoImageDeletingId(imageId);
          try {
            await deleteRepoImage(imageId);
            setSelectedRepoImageIds(prev => {
              const next = new Set(prev);
              next.delete(imageId);
              return next;
            });
            toast.success(t("m.repo.imageDeleted"));
            loadRepoSections();
          } catch {
            toast.error(t("m.repo.deleteImageFailed"));
          } finally {
            setRepoImageDeletingId(null);
          }
        },
      },
    });
  };

  const toggleSelectRepoImage = (imageId: number) => {
    setSelectedRepoImageIds(prev => {
      const next = new Set(prev);
      if (next.has(imageId)) next.delete(imageId);
      else next.add(imageId);
      return next;
    });
  };

  const toggleSelectAllRepoImages = (section: RepoSection) => {
    const sectionIds = section.images.map(image => image.id);
    const allSelected = sectionIds.every(id => selectedRepoImageIds.has(id));
    setSelectedRepoImageIds(prev => {
      const next = new Set(prev);
      if (allSelected) {
        sectionIds.forEach(id => next.delete(id));
      } else {
        sectionIds.forEach(id => next.add(id));
      }
      return next;
    });
  };

  const handleDeleteSelectedRepoImages = async (section: RepoSection) => {
    const selected = section.images.filter(image => selectedRepoImageIds.has(image.id));
    if (selected.length === 0) return;
    toast(t("m.repo.deleteSelectedConfirmation", { count: selected.length, section: section.name }), {
      action: {
        label: t("m.delete"),
        onClick: async () => {
          setRepoImageBulkDeleting(true);
          try {
            await Promise.all(selected.map(image => deleteRepoImage(image.id)));
            setSelectedRepoImageIds(prev => {
              const next = new Set(prev);
              selected.forEach(image => next.delete(image.id));
              return next;
            });
            toast.success(t("m.repo.deletedSelected", { count: selected.length }));
            loadRepoSections();
          } catch {
            toast.error(t("m.repo.deleteSelectedFailed"));
          } finally {
            setRepoImageBulkDeleting(false);
          }
        },
      },
    });
  };

  const loadData = async () => {
    try {
      if (!hasLoadedMenuDataRef.current) setLoading(true);
      const [menuData, catData] = await Promise.all([fetchMenu(true), fetchCategories()]);
      setItems(menuData);
      setCategories(catData);
      hasLoadedMenuDataRef.current = true;
    } catch { toast.error(t("m.loadMenuFailed")); }
    finally { setLoading(false); }
  };

  const sorted = [...categories].sort((a, b) => a.display_order - b.display_order);

  // ── DnD drag end
  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = sorted.findIndex(c => c.id === active.id);
    const newIndex = sorted.findIndex(c => c.id === over.id);
    const reordered = arrayMove(sorted, oldIndex, newIndex);
    // Optimistic update
    setCategories(reordered.map((c, i) => ({ ...c, display_order: i })));
    try {
      await reorderCategories(reordered.map((c, i) => ({ id: c.id, display_order: i })));
    } catch {
      toast.error(t("m.category.reorderFailed"));
      loadData(); // Revert on failure
    }
  };

  // ── Section CRUD
  const handleCreateSection = async () => {
    if (!newSectionName.trim()) return;
    try {
      await createCategory(newSectionName.trim());
      setNewSectionName(""); setAddingSection(false);
      toast.success(t("m.category.created"));
      loadData();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "";
      safeConsoleError("Failed to create menu section", e);
      toast.error(msg.includes("409") ? t("m.category.nameExists") : t("m.category.createFailed"));
    }
  };

  const handleRenameSection = async (id: number) => {
    if (!renameValue.trim()) return;
    try {
      await updateCategory(id, { name: renameValue.trim() });
      setRenamingId(null); setRenameValue("");
      toast.success(t("m.category.renamed"));
      loadData();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "";
      safeConsoleError("Failed to rename menu section", e);
      toast.error(msg.includes("409") ? t("m.category.nameExists") : t("m.category.renameFailed"));
    }
  };

  const handleDeleteSection = async () => {
    if (!deletingCategory) return;
    try {
      await deleteCategory(deletingCategory.id);
      setDeletingCategory(null);
      toast.success(t("m.category.deleted"));
      loadData();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "";
      safeConsoleError("Failed to delete menu section", e);
      toast.error(msg.includes("400") ? t("m.category.cannotDeleteOnlySection") : t("m.category.deleteFailed"));
    }
  };

  // ── Item assignment
  const initAssignDraft = (catId: number) => {
    const current = new Set(items.filter(i => i.category_id === catId).map(i => i.id));
    setAssignDraft(prev => ({ ...prev, [catId]: current }));
  };

  const toggleItemAssign = (catId: number, itemId: number) => {
    setAssignDraft(prev => {
      const next = new Set(prev[catId] ?? []);
      if (next.has(itemId)) next.delete(itemId); else next.add(itemId);
      return { ...prev, [catId]: next };
    });
  };

  const saveAssignments = async (catId: number) => {
    setAssignSaving(catId);
    const draft = assignDraft[catId] ?? new Set<number>();
    try {
      const toAdd = items.filter(i => draft.has(i.id) && i.category_id !== catId);
      const toRemove = items.filter(i => !draft.has(i.id) && i.category_id === catId);
      const updates: Promise<unknown>[] = [
        ...toAdd.map(item => updateMenuItem(item.id, { category_id: catId })),
        ...toRemove.map(async item => {
          const fallback = categories.find(c => c.id !== catId);
          if (fallback) await updateMenuItem(item.id, { category_id: fallback.id });
        }),
      ];
      await Promise.all(updates);
      toast.success(t("m.category.assignmentsSaved"));
      loadData();
    } catch { toast.error(t("m.category.assignmentsFailed")); }
    finally { setAssignSaving(null); }
  };

  // ── Menu item CRUD
  const handleUploadPatternFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!editingItem) return;

    try {
      if (editingItem.id) {
        const result = await uploadMenuItemPatternImage(editingItem.id, file, file.name);
        setEditingItem(p => ({ ...p, pattern_id: result.pattern_id, pattern_image_url: result.image_url }));
      } else {
        const result = await createPattern(file, file.name);
        if (result?.pattern) {
          setPatterns(prev => [result.pattern, ...prev]);
          setEditingItem(p => ({ ...p, pattern_id: result.pattern.id, pattern_image_url: result.pattern.image_url }));
        }
      }
      toast.success(t("m.pattern.uploaded"));
    } catch {
      toast.error(t("m.pattern.uploadFailed"));
    } finally {
      if (patternInputRef.current) patternInputRef.current.value = "";
    }
  };

  const handleSave = async () => {
    if (!editingItem?.name || !editingItem?.category_id) {
      toast.error(t("m.fillRequired")); return;
    }
    if (!editingItem.is_dynamic_price && editingItem.price == null) {
      toast.error(t("m.fillRequired")); return;
    }
    const payload: MenuItemPayload = {
      name: editingItem.name,
      description: editingItem.description,
      price: editingItem.is_dynamic_price ? undefined : editingItem.price,
      category_id: editingItem.category_id,
      image_url: editingItem.image_url,
      pattern_id: editingItem.pattern_id,
      repo_image_id: editingItem.repo_image_id,
      is_available: editingItem.is_available,
      is_popular: editingItem.is_popular,
      is_promo: editingItem.is_promo,
      promo_label: editingItem.promo_label,
      promo_affects_price: editingItem.promo_affects_price,
      promo_discount_percent: editingItem.promo_discount_percent,
      card_size: editingItem.card_size,
      is_dynamic_price: editingItem.is_dynamic_price,
      type: editingItem.type,
    };
    setSavingItem(true);
    let finalItemId = editingItem.id;
    try {
      if (finalItemId) {
        await updateMenuItem(finalItemId, payload);
      } else {
        const result = await createMenuItem(payload);
        finalItemId = result.id;
        setEditingItem(current => current ? { ...current, id: result.id } : current);
      }
    } catch (error) {
      safeConsoleError("Failed to save menu item", error);
      toast.error(t("m.saveFailed"));
      setSavingItem(false);
      return;
    }

    try {
      if (imageSrc) {
        const cropper = cropperRef.current?.cropper;
        if (!cropper || !finalItemId) throw new Error("The selected photo could not be prepared.");
        const canvas = cropper.getCroppedCanvas();
        if (!canvas) throw new Error("The selected photo could not be prepared.");
        const blob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(result => result ? resolve(result) : reject(new Error("The selected photo could not be encoded.")), "image/jpeg", 0.9);
        });
        await uploadMenuItemImage(finalItemId, blob);
      }
      toast.success(editingItem.id ? t("m.itemUpdated") : t("m.itemCreated"));
      await loadData();
      setImageSrc(null);
      setIsDialogOpen(false);
    } catch (error) {
      safeConsoleError("Failed to upload menu item photo", error);
      const message = error instanceof Error ? ` ${error.message}` : "";
      toast.error(`${t("m.photoUploadFailed", "The item was saved, but its photo could not be uploaded. Please try again.")}${message}`);
      if (finalItemId) await loadData();
    } finally {
      setSavingItem(false);
    }
  };

  const handleRemoveMenuItemImage = async () => {
    if (!editingItem) return;
    if (!editingItem.id) {
      setEditingItem(current => current ? { ...current, image_url: null, repo_image_id: null, repo_image_url: null } : current);
      return;
    }

    setRemovingItemImage(true);
    try {
      await deleteMenuItemImage(editingItem.id);
      setEditingItem(current => current ? { ...current, image_url: null, repo_image_id: null, repo_image_url: null } : current);
      await loadData();
      toast.success(t("m.photoRemoved", "Photo removed."));
    } catch (error) {
      safeConsoleError("Failed to remove menu item photo", error);
      const message = error instanceof Error ? ` ${error.message}` : "";
      toast.error(`${t("m.photoRemoveFailed", "Could not remove the photo.")}${message}`);
    } finally {
      setRemovingItemImage(false);
    }
  };

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (!["image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif"].includes(file.type)) {
        toast.error(t("m.menuImageFormatUnsupported", "Choose a JPEG, PNG, WebP, or GIF image."));
        e.target.value = "";
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        toast.error(t("m.menuImageTooLarge", "The image must be 10 MB or smaller."));
        e.target.value = "";
        return;
      }
      const reader = new FileReader();
      reader.onload = () => { setImageSrc(reader.result as string); };
      reader.onerror = () => {
        safeConsoleError("Failed to read selected menu item photo", reader.error);
        toast.error(t("m.photoReadFailed", "Could not read the selected photo."));
      };
      reader.readAsDataURL(file);
    }
  };

  const handleDelete = async (id: number) => {
    toast(t("m.confirmDelete"), {
      action: {
        label: t("m.delete"),
        onClick: async () => {
          try { await deleteMenuItem(id); toast.success(t("m.itemDeleted")); loadData(); }
          catch { toast.error(t("m.deleteFailed")); }
        },
      },
    });
  };

  // Fallback section for the delete dialog
  const deleteFallback = deletingCategory
    ? sorted.find(c => c.id !== deletingCategory.id)
    : null;

  const filteredItems = items.filter(i => i.name.toLowerCase().includes(search.toLowerCase()));
  const fixedPriceItems = filteredItems.filter(i => !i.is_dynamic_price);
  const dynamicPriceItems = filteredItems.filter(i => i.is_dynamic_price);

  return (
    <div className="space-y-8 animate-fade-up" dir={i18n.dir()}>

      <CustomerFeaturedSectionsManager
        items={items}
        menuLoading={loading}
        settingsRefreshVersion={customerSectionsRefreshVersion}
      />

      {/* ══ REPO REPOSITORY ═══════════════════════════════════════════════════════ */}
      <div className="border rounded-xl bg-card shadow-sm overflow-hidden">
        <div
          className="px-6 py-4 border-b bg-muted/30 flex items-center justify-between gap-4 cursor-pointer hover:bg-muted/40 transition-colors"
          onClick={() => setShowRepoRepository(!showRepoRepository)}
        >
          <div className="flex items-center gap-2">
            <Layers className="h-5 w-5 text-primary" />
            <div>
              <h3 className="font-semibold text-lg leading-none">{t("m.repo.title")}</h3>
              <p className="text-sm text-muted-foreground mt-1">{t("m.repo.description")}</p>
            </div>
          </div>
          {showRepoRepository ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </div>

        {showRepoRepository && (
          <div className="p-6 space-y-4">
            <div className="flex flex-wrap gap-2 border-b border-border pb-4">
              <Button
                variant={repoRepositoryTab === "pattern" ? "secondary" : "ghost"}
                size="sm"
                onClick={() => setRepoRepositoryTab("pattern")}
              >
                {t("m.pattern.title")}
              </Button>
              <Button
                variant={repoRepositoryTab === "image" ? "secondary" : "ghost"}
                size="sm"
                onClick={() => setRepoRepositoryTab("image")}
              >
                {t("m.repo.imageRepository")}
              </Button>
            </div>

            {repoRepositoryTab === "pattern" ? (
              <div className="max-h-[400px] overflow-y-auto">
                <PatternRepositoryTab refreshVersion={patternRefreshVersion} />
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-[1fr_auto] items-end">
                  <div className="grid gap-2">
                    <Label>{t("m.repo.sectionName")}</Label>
                    <Input
                      value={newRepoSectionName}
                      onChange={e => setNewRepoSectionName(e.target.value)}
                      placeholder={t("m.repo.newSectionPlaceholder")}
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label>{t("m.repo.maxSizeKb")}</Label>
                    <Input
                      type="number"
                      value={newRepoSectionMaxBytes}
                      onChange={e => setNewRepoSectionMaxBytes(e.target.value)}
                      placeholder="100"
                    />
                  </div>
                  <Button size="sm" onClick={handleCreateRepoSection} disabled={!newRepoSectionName.trim() || repoSectionLoading}>
                    {repoSectionLoading ? t("m.creating") : t("m.repo.createSection")}
                  </Button>
                </div>

                {repoSections.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                    {t("m.repo.noSections")}
                  </div>
                ) : (
                  <div className="space-y-4">
                    {repoSections.map(section => (
                      <div key={section.id} className="rounded-2xl border p-4 bg-slate-50">
                        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-semibold">{section.name}</p>
                            <p className="text-xs text-muted-foreground">{t("m.repo.maxImageSize", { size: (section.max_bytes / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 }), count: section.images.length })}</p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <Button size="sm" variant="outline" onClick={() => startEditRepoSection(section)}>
                              {t("m.edit")}
                            </Button>
                            <Button size="sm" variant="destructive" onClick={() => handleDeleteRepoSection(section.id)} disabled={repoSectionDeleteLoading === section.id}>
                              {repoSectionDeleteLoading === section.id ? t("m.deleting") : t("m.repo.deleteSection")}
                            </Button>
                            <label className="inline-flex">
                              <input type="file" accept="image/*" className="hidden"
                                onChange={e => {
                                  const file = e.target.files?.[0] ?? null;
                                  handleUploadRepoImage(section.id, file);
                                  if (e.target) e.target.value = "";
                                }} />
                              <Button size="sm" variant="outline" disabled={repoImageUploadingSection === section.id}>
                                {repoImageUploadingSection === section.id ? t("m.uploading") : t("m.repo.uploadImage")}
                              </Button>
                            </label>
                          </div>
                        </div>

                        {editingRepoSectionId === section.id ? (
                          <div className="mt-4 rounded-xl border border-border bg-white p-4 space-y-3">
                            <div className="grid gap-2 sm:grid-cols-2">
                              <div className="grid gap-2">
                                <Label>{t("m.repo.sectionName")}</Label>
                                <Input value={editingRepoSectionName}
                                  onChange={e => setEditingRepoSectionName(e.target.value)}
                                  placeholder={t("m.repo.sectionName")} />
                              </div>
                              <div className="grid gap-2">
                                <Label>{t("m.repo.maxSizeKb")}</Label>
                                <Input type="number" value={editingRepoSectionMaxBytes}
                                  onChange={e => setEditingRepoSectionMaxBytes(e.target.value)}
                                  placeholder="100" />
                              </div>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <Button size="sm" onClick={() => handleSaveRepoSection(section.id)} disabled={repoSectionSaveLoading}>
                                {repoSectionSaveLoading ? t("m.saving") : t("m.saveChanges")}
                              </Button>
                              <Button size="sm" variant="ghost" onClick={cancelEditRepoSection}>{t("m.cancel")}</Button>
                            </div>
                          </div>
                        ) : null}

                        {section.images.length > 0 ? (
                          <>
                            <div className="flex flex-wrap items-center justify-between gap-2 mt-4">
                              <div className="flex flex-wrap items-center gap-2">
                                <Button size="sm" variant="outline" onClick={() => toggleSelectAllRepoImages(section)}>
                                  {section.images.every(image => selectedRepoImageIds.has(image.id)) ? t("m.repo.clearAll") : t("m.repo.selectAll", { count: section.images.length })}
                                </Button>
                                <span className="text-xs text-muted-foreground">{t("m.repo.selectedCount", { count: section.images.filter(image => selectedRepoImageIds.has(image.id)).length })}</span>
                              </div>
                              <Button size="sm" variant="destructive"
                                disabled={section.images.filter(image => selectedRepoImageIds.has(image.id)).length === 0 || repoImageBulkDeleting}
                                onClick={() => handleDeleteSelectedRepoImages(section)}>
                                {repoImageBulkDeleting ? t("m.deleting") : t("m.repo.deleteSelected")}
                              </Button>
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4">
                              {section.images.map(image => (
                                <div key={image.id} className={`relative overflow-hidden rounded-xl border bg-white shadow-sm ${selectedRepoImageIds.has(image.id) ? "ring-2 ring-primary" : ""}`}>
                                  <label className="absolute left-2 top-2 z-10 inline-flex items-center gap-1 rounded-full bg-white/90 px-2 py-1 text-[11px] text-slate-700 shadow-sm">
                                    <input type="checkbox" checked={selectedRepoImageIds.has(image.id)}
                                      onChange={() => toggleSelectRepoImage(image.id)}
                                      className="h-4 w-4 rounded border"
                                    />
                                    <span>{t("m.select")}</span>
                                  </label>
                                  <button
                                    className="absolute right-2 top-2 z-10 rounded-full bg-white/90 p-1 text-destructive shadow-sm hover:bg-destructive/10"
                                    onClick={() => handleDeleteRepoImage(image.id)}
                                    disabled={repoImageDeletingId === image.id}
                                    type="button"
                                  >
                                    {repoImageDeletingId === image.id ? "…" : <X className="h-3 w-3" />}
                                  </button>
                                  <img src={image.image_url} alt={image.name} className="h-24 w-full object-cover" />
                                  <div className="p-2 text-xs">
                                    <p className="font-medium truncate">{image.name}</p>
                                    <p className="text-muted-foreground">{(image.size_bytes / 1024).toFixed(1)} KB</p>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </>
                        ) : (
                          <p className="text-xs text-muted-foreground mt-3">{t("m.repo.noImages")}</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ══ SECTIONS ════════════════════════════════════════════════════════ */}
      <div className="border rounded-xl bg-card shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b bg-muted/30 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Layers className="h-5 w-5 text-primary" />
            <div>
              <h3 className="font-semibold text-lg leading-none">{t("m.menuSections")}</h3>
              <p className="text-sm text-muted-foreground mt-1">{t("m.category.reorderAndAssignHelp")}</p>
            </div>
          </div>
          <Button size="sm" variant="outline" className="gap-1.5 shrink-0" onClick={() => setAddingSection(v => !v)}>
            <Plus className="h-4 w-4" /> {t("m.category.addSection")}
          </Button>
        </div>

        {addingSection && (
          <div className="px-6 py-4 border-b bg-accent/5 flex gap-3 items-center">
            <Input autoFocus placeholder={t("m.category.newSectionName")} value={newSectionName}
              onChange={e => setNewSectionName(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); handleCreateSection(); } if (e.key === "Escape") setAddingSection(false); }}
              className="max-w-xs" />
            <Button size="sm" onClick={handleCreateSection} disabled={!newSectionName.trim()}>{t("m.create")}</Button>
            <Button size="sm" variant="ghost" onClick={() => { setAddingSection(false); setNewSectionName(""); }}>{t("m.cancel")}</Button>
          </div>
        )}

        {loading ? (
          <div className="px-6 py-8 space-y-4">
            <CardSkeleton />
            <CardSkeleton />
          </div>
        ) : sorted.length === 0 ? (
          <div className="px-6 py-8 text-center text-muted-foreground">{t("m.category.noSections")}</div>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext items={sorted.map(c => c.id)} strategy={verticalListSortingStrategy}>
              {sorted.map(cat => (
                <SortableCategoryRow
                  key={cat.id}
                  cat={cat}
                  items={items}
                  categories={categories}
                  isRenaming={renamingId === cat.id}
                  renameValue={renameValue}
                  isOpen={openSection === cat.id}
                  assignDraft={assignDraft}
                  assignSaving={assignSaving}
                  onRenameStart={c => { setRenamingId(c.id); setRenameValue(c.name); }}
                  onRenameChange={setRenameValue}
                  onRenameConfirm={handleRenameSection}
                  onRenameCancel={() => setRenamingId(null)}
                  onDeleteRequest={setDeletingCategory}
                  onToggleOpen={(id, open) => {
                    if (open) initAssignDraft(id);
                    setOpenSection(open ? id : null);
                  }}
                  onItemToggle={toggleItemAssign}
                  onSaveAssignments={saveAssignments}
                />
              ))}
            </SortableContext>
          </DndContext>
        )}
      </div>

      {/* ══ SEARCH ═══════════════════════════════════════════════════════════ */}
      <Input placeholder={t("m.searchMenuItems")} value={search} onChange={e => setSearch(e.target.value)} className="max-w-md bg-white shadow-sm" />

      {/* ══ MENU ITEMS - FIXED PRICE PRODUCTS ════════════════════════════════════════ */}
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-gray-900">{t("m.fixedPriceProducts")}</h2>
            <p className="text-sm text-gray-500">{t("m.fixedPriceProductsDesc")}</p>
          </div>
          <Button onClick={() => { setImageSrc(null); setVariationsTab(false); setEditingItem({ is_available: true, price: 0, card_size: 'normal', type: 'food', is_dynamic_price: false }); setIsDialogOpen(true); }}>
            <Plus className="me-2 h-4 w-4" /> {t("m.addFixedPriceItem")}
          </Button>
        </div>

        {loading ? (
          <div className="space-y-4 py-12">
            {[...Array(6)].map((_, i) => (
              <MenuItemSkeleton key={i} />
            ))}
          </div>
        ) : fixedPriceItems.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
            {t("m.noFixedPriceItems", "No fixed price items yet. Click the button above to add one.")}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
            {fixedPriceItems.map(item => {
              const pattern = patterns.find(p => p.id === item.pattern_id);
              const patternImage = item.pattern_image_url || pattern?.image_url || item.default_pattern_image_url;
              return (
              <Card key={item.id} className={`overflow-hidden transition-all shadow-sm hover:shadow-md ${!item.is_available ? "opacity-60 grayscale" : ""} relative`}>
                {patternImage && (
                  <div className="absolute inset-0 z-0 pointer-events-none">
                    <img src={patternImage}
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
                <div className="relative z-10">
                  <div className="h-32 bg-gray-100 relative overflow-hidden">
                    { (item.image_url || item.repo_image_url)
                      ? <img src={item.image_url || item.repo_image_url || undefined} alt={item.name} className="w-full h-full object-cover" />
                      : <div className="w-full h-full flex items-center justify-center text-gray-400"><ImageIcon className="h-8 w-8 opacity-50" /></div>}
                    <div className="absolute top-2 end-2 flex gap-1">
                      {item.is_popular && <span className="bg-orange-100 text-orange-700 p-1.5 rounded-full shadow-sm"><Star className="h-3.5 w-3.5" /></span>}
                      {item.is_promo && <span className="bg-pink-100 text-pink-700 p-1.5 rounded-full shadow-sm"><Tag className="h-3.5 w-3.5" /></span>}
                      {item.option_groups && item.option_groups.length > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setImageSrc(null);
                            setEditingItem(item);
                            setVariationsTab(true);
                            setIsDialogOpen(true);
                          }}
                          className="bg-violet-100 text-violet-700 p-1.5 rounded-full shadow-sm hover:bg-violet-200 focus:outline-none focus:ring-2 focus:ring-violet-400"
                          title={t("m.modifier.groupCount", { count: item.option_groups.length })}
                        >
                          <Settings2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <CardContent className="p-4 bg-white">
                    <div className="mb-2">
                      <h3 className="font-semibold text-gray-900 line-clamp-1">{item.name}</h3>
                      <p className="text-xs text-gray-500 font-medium">{item.category_name}</p>
                    </div>
                    <div className="flex justify-between items-center mt-4">
                      <span className="font-bold text-gray-900 bg-gray-100 px-2 py-1 rounded-md text-sm">{formatMYR(item.price)}</span>
                      <div className="flex gap-1">
                        <Button variant="ghost" size="sm" className="h-8 w-8 p-0"
                          onClick={() => { setImageSrc(null); setVariationsTab(false); setEditingItem(item); setIsDialogOpen(true); }}>
                          <Edit2 className="h-4 w-4" />
                        </Button>
                        <Button variant="ghost" size="sm" className="h-8 w-8 p-0 text-red-500 hover:text-red-700 hover:bg-red-50"
                          onClick={() => handleDelete(item.id)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </div>
              </Card>
              );
            })}
          </div>
        )}
      </div>

      {/* ══ MENU ITEMS - DYNAMIC PRICE PRODUCTS ════════════════════════════════════════ */}
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-gray-900">{t("m.dynamicPriceProducts")}</h2>
            <p className="text-sm text-gray-500">{t("m.dynamicPriceProductsDesc")}</p>
          </div>
          <Button onClick={() => { setImageSrc(null); setVariationsTab(false); setEditingItem({ is_available: true, price: 0, card_size: 'normal', type: 'food', is_dynamic_price: true }); setIsDialogOpen(true); }}>
            <Plus className="me-2 h-4 w-4" /> {t("m.addDynamicPriceItem")}
          </Button>
        </div>

        {loading ? (
          <div className="space-y-4 py-12">
            {[...Array(6)].map((_, i) => (
              <MenuItemSkeleton key={i} />
            ))}
          </div>
        ) : dynamicPriceItems.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
            {t("m.noDynamicPriceItems", "No dynamic price items yet. Click the button above to add one.")}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
            {dynamicPriceItems.map(item => {
              const pattern = patterns.find(p => p.id === item.pattern_id);
              const patternImage = item.pattern_image_url || pattern?.image_url || item.default_pattern_image_url;
              return (
              <Card key={item.id} className={`overflow-hidden transition-all shadow-sm hover:shadow-md ${!item.is_available ? "opacity-60 grayscale" : ""} relative`}>
                {patternImage && (
                  <div className="absolute inset-0 z-0 pointer-events-none">
                    <img src={patternImage}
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
                <div className="relative z-10">
                  <div className="h-32 bg-gray-100 relative overflow-hidden">
                    { (item.image_url || item.repo_image_url)
                      ? <img src={item.image_url || item.repo_image_url || undefined} alt={item.name} className="w-full h-full object-cover" />
                      : <div className="w-full h-full flex items-center justify-center text-gray-400"><ImageIcon className="h-8 w-8 opacity-50" /></div>}
                    <div className="absolute top-2 end-2 flex gap-1">
                      {item.is_popular && <span className="bg-orange-100 text-orange-700 p-1.5 rounded-full shadow-sm"><Star className="h-3.5 w-3.5" /></span>}
                      {item.is_promo && <span className="bg-pink-100 text-pink-700 p-1.5 rounded-full shadow-sm"><Tag className="h-3.5 w-3.5" /></span>}
                      {item.option_groups && item.option_groups.length > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setImageSrc(null);
                            setEditingItem(item);
                            setVariationsTab(true);
                            setIsDialogOpen(true);
                          }}
                          className="bg-violet-100 text-violet-700 p-1.5 rounded-full shadow-sm hover:bg-violet-200 focus:outline-none focus:ring-2 focus:ring-violet-400"
                          title={`${item.option_groups.length} variation group(s)`}
                        >
                          <Settings2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <CardContent className="p-4 bg-white">
                    <div className="mb-2">
                      <h3 className="font-semibold text-gray-900 line-clamp-1">{item.name}</h3>
                      <p className="text-xs text-gray-500 font-medium">{item.category_name}</p>
                    </div>
                    <div className="flex justify-between items-center mt-4">
                      <span className="text-xs font-semibold text-amber-700 bg-amber-50 px-2 py-1 rounded-md">{t("m.dynamicPriceLabel", "Dynamic Price")}</span>
                      <div className="flex gap-1">
                        <Button variant="ghost" size="sm" className="h-8 w-8 p-0"
                          onClick={() => { setImageSrc(null); setVariationsTab(false); setEditingItem(item); setIsDialogOpen(true); }}>
                          <Edit2 className="h-4 w-4" />
                        </Button>
                        <Button variant="ghost" size="sm" className="h-8 w-8 p-0 text-red-500 hover:text-red-700 hover:bg-red-50"
                          onClick={() => handleDelete(item.id)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </div>
              </Card>
              );
            })}
          </div>
        )}
      </div>

      {/* ══ DELETE SECTION DIALOG ══════════════════════════════════════════ */}
      <Dialog open={!!deletingCategory} onOpenChange={open => { if (!open) setDeletingCategory(null); }}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="h-5 w-5" /> {t("m.category.deleteSection")}
            </DialogTitle>
            <DialogDescription className="pt-2">
              {t("m.category.deleteConfirmation", { section: deletingCategory?.name })}
              {deleteFallback ? (
                <> {t("m.category.deleteMoveHelp", { section: deleteFallback.name })}</>
              ) : (
                <> <span className="text-destructive font-medium">{t("m.category.cannotDeleteOnlySection")}</span></>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setDeletingCategory(null)}>{t("m.cancel")}</Button>
            <Button variant="destructive" disabled={!deleteFallback} onClick={handleDeleteSection}>
              {t("m.category.deleteSection")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ══ ITEM EDIT DIALOG ═══════════════════════════════════════════════ */}
      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent className="sm:max-w-[520px] max-h-[92vh] overflow-y-auto" dir={i18n.dir()}>
          <DialogHeader>
            <DialogTitle>{editingItem?.id ? t("m.editMenuItem") : t("m.newMenuItem")}</DialogTitle>
            <DialogDescription>{t("m.menuDialogDesc")}</DialogDescription>
          </DialogHeader>

          {/* Tab bar inside dialog */}
          {editingItem?.id && (
            <div className="flex gap-1 bg-muted/50 rounded-lg p-1 mt-1">
              <button onClick={() => setVariationsTab(false)}
                className={`flex-1 text-sm rounded-md py-1.5 font-medium transition-colors ${!variationsTab ? "bg-background shadow text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                {t("m.menuItem.detailsTab")}
              </button>
              <button onClick={() => setVariationsTab(true)}
                className={`flex-1 text-sm rounded-md py-1.5 font-medium transition-colors ${variationsTab ? "bg-background shadow text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                {t("m.menuItem.variationsTab")}
              </button>
            </div>
          )}

          {/* ── VARIATIONS TAB ── */}
          {variationsTab && editingItem?.id ? (
            <div className="py-4">
              <p className="text-sm text-muted-foreground mb-4">
                {t("m.menuItem.variationsHelp")}
              </p>
              <VariationsEditor itemId={editingItem.id} />
            </div>
          ) : (
            /* ── DETAILS TAB ── */
            <div className="grid gap-4 py-4">
              <div className="grid gap-2">
                <Label>{t("m.itemName")}</Label>
                <Input value={editingItem?.name || ""} onChange={e => setEditingItem(p => ({ ...p, name: e.target.value }))} />
              </div>
              <div className="grid grid-cols-2 gap-4">
                {editingItem?.is_dynamic_price ? (
                  <div className="grid gap-2">
                    <Label>{t("m.dynamicPriceLabel", "Dynamic Price")}</Label>
                    <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-sm text-amber-800">
                      <p>{t("m.dynamicPriceNote")}</p>
                    </div>
                  </div>
                ) : (
                  <div className="grid gap-2">
                    <Label>{t("m.price")}</Label>
                    <Input type="number" step="0.01" value={editingItem?.price || ""} onChange={e => setEditingItem(p => ({ ...p, price: parseFloat(e.target.value) }))} />
                  </div>
                )}
                <div className="grid gap-2">
                  <Label>{t("m.category")}</Label>
                  <Select value={editingItem?.category_id?.toString()} onValueChange={v => setEditingItem(p => ({ ...p, category_id: parseInt(v) }))}>
                    <SelectTrigger><SelectValue placeholder={t("m.selectCategory")} /></SelectTrigger>
                    <SelectContent>
                      {categories.map(c => <SelectItem key={c.id} value={c.id.toString()}>{c.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid gap-2">
                <Label>{t("m.description")}</Label>
                <Input value={editingItem?.description || ""} onChange={e => setEditingItem(p => ({ ...p, description: e.target.value }))} />
              </div>
              <div className="grid gap-2">
                <Label>{t("m.productType")}</Label>
                <Select value={editingItem?.type || "food"} onValueChange={v => {
                  if (v === "food" || v === "drink" || v === "merchandise") {
                    setEditingItem(p => p ? { ...p, type: v } : p);
                  }
                }}>
                  <SelectTrigger><SelectValue placeholder={t("m.selectType")} /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="food">{t("m.food")}</SelectItem>
                    <SelectItem value="drink">{t("m.drink")}</SelectItem>
                    <SelectItem value="merchandise">{t("m.merchandise")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Image */}
              <div className="grid gap-2">
                <Label>{t("m.menuImage")}</Label>
                {!imageSrc ? (
                  <div className="border-2 border-dashed border-gray-200 rounded-xl p-4 flex flex-col items-center gap-2">
                    {(editingItem?.image_url || selectedRepoImage?.image_url || editingItem?.repo_image_url) && (
                      <>
                        <img src={editingItem?.image_url || selectedRepoImage?.image_url || editingItem?.repo_image_url || undefined} alt="" className="h-24 object-contain mb-2 rounded shadow-sm" />
                        <Button type="button" variant="outline" size="sm" onClick={() => void handleRemoveMenuItemImage()} disabled={removingItemImage || savingItem}>
                          {removingItemImage ? t("m.removingPhoto", "Removing photo...") : t("m.removePhoto", "Remove photo")}
                        </Button>
                      </>
                    )}
                    <Input type="file" accept=".jpg,.jpeg,.png,.webp,.gif,image/jpeg,image/png,image/webp,image/gif" onChange={onFileChange} className="max-w-[250px]" />
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="relative h-[260px] w-full bg-black rounded-xl overflow-hidden">
                      <Cropper ref={cropperRef} src={imageSrc} style={{ height: "100%", width: "100%" }}
                        aspectRatio={4 / 3} guides viewMode={1} background={false} responsive checkOrientation={false} />
                    </div>
                    <div className="flex flex-wrap justify-center gap-2">
                      <Button type="button" variant="outline" size="sm" onClick={() => cropperRef.current?.cropper.rotate(90)}>
                        <RotateCw className="h-4 w-4 me-1" /> {t("m.rotate")}
                      </Button>
                      <Button type="button" variant="outline" size="sm" onClick={() => {
                        const c = cropperRef.current?.cropper;
                        if (c) c.scaleX((c.getData().scaleX || 1) === 1 ? -1 : 1);
                      }}><FlipHorizontal className="h-4 w-4 me-1" /> {t("m.flip")}</Button>
                      <Button type="button" variant="outline" size="sm" onClick={() => cropperRef.current?.cropper.zoom(0.1)}>
                        <ZoomIn className="h-4 w-4 me-1" /> {t("m.zoomIn")}
                      </Button>
                      <Button type="button" variant="outline" size="sm" onClick={() => cropperRef.current?.cropper.zoom(-0.1)}>
                        <ZoomOut className="h-4 w-4 me-1" /> {t("m.zoomOut")}
                      </Button>
                      <Button type="button" variant="ghost" size="sm" className="text-red-500" onClick={() => setImageSrc(null)}>
                        <Trash2 className="h-4 w-4 me-1" /> {t("m.cancelImage")}
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              {/* Toggles */}
              <div className="bg-gray-50 p-4 rounded-xl space-y-4 border border-gray-100 text-start">
                <h4 className="font-semibold text-sm border-b pb-2">{t("m.manualOverrides")}</h4>
                <div className="flex items-start gap-3 sm:items-center sm:gap-4">
                  <div className="flex-1 space-y-0.5">
                    <Label htmlFor="menu-item-sold-out">{t("m.markSoldOut")}</Label>
                    <p className="text-xs text-gray-500">{t("m.markSoldOutDesc")}</p>
                  </div>
                  <Switch
                    id="menu-item-sold-out"
                    checked={editingItem?.is_available === false}
                    onCheckedChange={soldOut => setEditingItem(p => ({ ...p, is_available: !soldOut }))}
                  />
                </div>
                <div className="flex items-start gap-3 sm:items-center sm:gap-4">
                  <div className="flex-1 space-y-0.5">
                    <Label>{t("m.markPopular")}</Label>
                    <p className="text-xs text-gray-500">{t("m.markPopularDesc")}</p>
                  </div>
                  <Switch checked={editingItem?.is_popular || false} onCheckedChange={c => setEditingItem(p => ({ ...p, is_popular: c }))} />
                </div>
                <div className="space-y-3 pt-2">
                  <div className="flex items-start gap-3 sm:items-center sm:gap-4">
                    <div className="flex-1 space-y-0.5">
                      <Label>{t("m.activePromo")}</Label>
                      <p className="text-xs text-gray-500">{t("m.activePromoDesc")}</p>
                    </div>
                    <Switch checked={editingItem?.is_promo || false} onCheckedChange={c => setEditingItem(p => ({ ...p, is_promo: c }))} />
                  </div>
                  {editingItem?.is_promo && (
                    <div className="space-y-4 pt-1 animate-in fade-in slide-in-from-top-2 text-start">
                      <div className="flex items-start gap-3 sm:items-center sm:gap-4 bg-white/60 p-3 rounded-lg border border-gray-100">
                        <div className="flex-1 space-y-0.5">
                          <Label>{t("m.promoAffectsPrice", "Promotion affects price")}</Label>
                          <p className="text-xs text-gray-500">{t("m.promoAffectsPriceDesc", "Determines if this promotion reduces the item's price.")}</p>
                        </div>
                        <Switch 
                          checked={editingItem?.promo_affects_price || false} 
                          onCheckedChange={c => {
                            setEditingItem(p => {
                              const updated = { ...p, promo_affects_price: c };
                              if (!c) {
                                updated.promo_discount_percent = null;
                              } else {
                                updated.promo_discount_percent = updated.promo_discount_percent || 10;
                                updated.promo_label = `${updated.promo_discount_percent}% OFF`;
                              }
                              return updated;
                            });
                          }} 
                        />
                      </div>

                      {editingItem?.promo_affects_price ? (
                        <div className="grid gap-2 animate-in fade-in slide-in-from-top-1">
                          <Label>{t("m.promoDiscountPercent", "Discount Percentage")}</Label>
                          <div className="relative flex items-center">
                            <Input 
                              type="number" 
                              min={1} 
                              max={100} 
                              placeholder="20"
                              value={editingItem?.promo_discount_percent ?? ""}
                              onChange={e => {
                                const val = parseInt(e.target.value, 10);
                                const clamped = isNaN(val) ? null : Math.max(1, Math.min(100, val));
                                setEditingItem(p => ({ 
                                  ...p, 
                                  promo_discount_percent: clamped,
                                  promo_label: clamped ? `${clamped}% OFF` : ""
                                }));
                              }}
                              className="pe-8"
                            />
                            <span className="absolute right-3 text-sm font-semibold text-gray-500">%</span>
                          </div>
                          <p className="text-xs text-gray-500">{t("m.promoDiscountPercentDesc", "Enter a percentage from 1% up to 100%.")}</p>
                        </div>
                      ) : (
                        <div className="grid gap-2 animate-in fade-in slide-in-from-top-1">
                          <Label>{t("m.promoBadgeLabel")}</Label>
                          <Input 
                            placeholder={t("m.promoBadgePlaceholder")} 
                            value={editingItem?.promo_label || ""}
                            onChange={e => setEditingItem(p => ({ ...p, promo_label: e.target.value }))} 
                          />
                        </div>
                      )}

                      {/* Actions for current promo config */}
                      <div className="flex flex-wrap gap-2 pt-3 border-t border-gray-100">
                        <Button 
                          type="button" 
                          variant="outline" 
                          size="sm" 
                          onClick={handleSavePromoTemplate}
                          className="text-xs bg-pink-50/50 hover:bg-pink-50 text-pink-700 border-pink-200"
                          title={t("m.promotionTemplate.saveAsTagTitle")}
                        >
                          <Plus className="h-3 w-3 mr-1" /> {t("m.saveAsTag", "Save as Tag")}
                        </Button>
                        <Button 
                          type="button" 
                          variant="destructive" 
                          size="sm" 
                          onClick={() => {
                            const promo_label = editingItem.promo_label || "";
                            const promo_affects_price = !!editingItem.promo_affects_price;
                            const promo_discount_percent = editingItem.promo_discount_percent || null;
                            handleApplyPromoToAll({ promo_label, promo_affects_price, promo_discount_percent });
                          }}
                          className="text-xs ml-auto font-semibold"
                          title={t("m.promotionTemplate.applyAllTitle")}
                        >
                          <Layers className="h-3 w-3 mr-1" /> {t("m.applyToAll", "Apply to All Products")}
                        </Button>
                      </div>

                      {/* Saved promo templates tags/chips */}
                      {promoTemplates.length > 0 && (
                        <div className="space-y-2 pt-3 border-t border-gray-100/60">
                          <Label className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">{t("m.quickPromotionTags", "Quick Promotion Tags")}</Label>
                          <div className="flex flex-wrap gap-2 max-h-32 overflow-y-auto p-0.5">
                            {promoTemplates.map(tpl => (
                              <div 
                                key={tpl.id}
                                className="inline-flex items-center gap-1.5 rounded-full bg-pink-50 border border-pink-100 px-3 py-1 text-xs text-pink-700 shadow-sm animate-in zoom-in-95 duration-150"
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingItem(p => ({
                                      ...p,
                                      is_promo: true,
                                      promo_label: tpl.promo_label,
                                      promo_affects_price: !!tpl.promo_affects_price,
                                      promo_discount_percent: tpl.promo_discount_percent
                                    }));
                                    toast.success(t("m.promotionTemplate.applied"));
                                  }}
                                  className="font-medium hover:underline text-left"
                                >
                                  {tpl.promo_label} {tpl.promo_affects_price ? `(${tpl.promo_discount_percent}%)` : ""}
                                </button>
                                <button
                                  type="button"
                                  onClick={async (e) => {
                                    e.stopPropagation();
                                    toast(t("m.promotionTemplate.deleteConfirmation", { name: tpl.promo_label }), {
                                      action: {
                                        label: t("m.delete"),
                                        onClick: async () => {
                                          try {
                                            await deletePromotionTemplate(tpl.id);
                                            toast.success(t("m.promotionTemplate.deleted"));
                                            loadPromoTemplates();
                                          } catch {
                                            toast.error(t("m.promotionTemplate.deleteFailed"));
                                          }
                                        },
                                      },
                                    });
                                  }}
                                  className="text-pink-400 hover:text-pink-600 rounded-full hover:bg-pink-100 p-0.5 ml-0.5 transition-colors"
                                  title={t("m.promotionTemplate.deleteTagTitle")}
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  <div className="grid gap-2 pt-1">
                    <div>
                      <Label>{t("m.pattern.overlayLabel")}</Label>
                      <p className="text-xs text-muted-foreground mt-1">{t("m.pattern.overlayHelp")}</p>
                    </div>
                    <div className="flex flex-col gap-3">
                      <div className="flex flex-col sm:flex-row sm:items-center sm:gap-3">
                        <div className="flex-1 min-w-0">
                          <Select value={editingItem?.pattern_id ? String(editingItem.pattern_id) : "none"}
                            onValueChange={value => setEditingItem(p => ({ ...p, pattern_id: value === "none" ? null : parseInt(value, 10) }))}>
                            <SelectTrigger><SelectValue placeholder={t("m.pattern.none")} /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">{t("m.pattern.none")}</SelectItem>
                              {patterns.map(pattern => (
                                <SelectItem key={pattern.id} value={String(pattern.id)}>{pattern.name}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" variant="ghost" onClick={() => setEditingItem(p => ({ ...p, pattern_id: null }))}>
                            {t("m.pattern.clear")}
                          </Button>
                        </div>
                      </div>
                      {selectedPatternImage ? (
                        <div className="flex items-center gap-3 rounded-xl border border-border p-3 bg-muted/60">
                          <div className="h-20 w-20 overflow-hidden rounded-xl bg-white shadow-sm">
                            <img src={selectedPatternImage} alt={t("m.pattern.selectedAlt")} className="h-full w-full object-cover" />
                          </div>
                          <div className="min-w-0">
                            <p className="font-medium text-sm">{editingItem?.pattern_id ? t("m.pattern.selected") : t("m.pattern.defaultFallback")}</p>
                            <p className="text-xs text-muted-foreground">{t("m.pattern.overlayAppearsOnCard")}</p>
                          </div>
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">{t("m.pattern.noneSelected")}</p>
                      )}
                    </div>
                  </div>
                  <div className="grid gap-2 pt-1">
                    <Label>{t("m.repo.image")}</Label>
                    <Select value={editingItem?.repo_image_id ? String(editingItem.repo_image_id) : "none"}
                      onValueChange={value => setEditingItem(p => ({
                        ...p,
                        repo_image_id: value === "none" ? null : parseInt(value, 10),
                        ...(value === "none" ? {} : { image_url: null }),
                      }))}>
                      <SelectTrigger><SelectValue placeholder={t("m.pattern.none")} /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">{t("m.pattern.none")}</SelectItem>
                        {repoSections.flatMap(section => section.images.map(image => (
                          <SelectItem key={image.id} value={String(image.id)}>{`${section.name}: ${image.name}`}</SelectItem>
                        )))}
                      </SelectContent>
                    </Select>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setEditingItem(p => ({ ...p, repo_image_id: null }))}>
                        {t("m.pattern.clear")}
                      </Button>
                    </div>
                    {selectedRepoImage ? (
                      <div className="flex items-center gap-3 rounded-xl border border-border p-3 bg-muted/60">
                        <div className="h-20 w-20 overflow-hidden rounded-xl bg-white shadow-sm">
                          <img src={selectedRepoImage.image_url} alt={t("m.repo.selectedImageAlt")} className="h-full w-full object-cover" />
                        </div>
                        <div className="min-w-0">
                          <p className="font-medium text-sm">{selectedRepoImage.name}</p>
                          <p className="text-xs text-muted-foreground">{t("m.repo.sectionLabel", { section: repoSections.find(s => s.id === selectedRepoImage.section_id)?.name ?? t("m.unknown") })}</p>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">{t("m.repo.noImageSelected")}</p>
                    )}
                  </div>
                  <div className="grid gap-2 pt-1">
                    <Label>{t("m.menuCard.size")}</Label>
                    <Select value={editingItem?.card_size || "normal"} onValueChange={v => {
                      if (v === "normal" || v === "large" || v === "extra_large") {
                        setEditingItem(p => p ? { ...p, card_size: v } : p);
                      }
                    }}>
                      <SelectTrigger><SelectValue placeholder={t("m.menuCard.normal")} /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="normal">{t("m.menuCard.normal")}</SelectItem>
                        <SelectItem value="large">{t("m.menuCard.large")}</SelectItem>
                        <SelectItem value="extra_large">{t("m.menuCard.extraLarge")}</SelectItem>
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">{t("m.menuCard.sizeHelp")}</p>
                  </div>
                </div>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setIsDialogOpen(false)} disabled={savingItem}>{t("m.cancel")}</Button>
            <Button onClick={handleSave} disabled={savingItem}>{savingItem ? t("m.saving", "Saving...") : t("m.saveItem")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
