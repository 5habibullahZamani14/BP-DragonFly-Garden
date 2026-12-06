import type { MenuItem } from "@/lib/api";

export const CUSTOMER_FEATURED_SECTIONS_SETTING_KEY = "customer_featured_sections";

export type CustomerFeaturedSectionKey = "chef_favorites" | "hot_deals" | "recommended";

export type CustomerFeaturedSection = {
  visible: boolean;
  item_ids: number[];
};

export type CustomerFeaturedSections = Record<CustomerFeaturedSectionKey, CustomerFeaturedSection>;

const sectionKeys: CustomerFeaturedSectionKey[] = ["chef_favorites", "hot_deals", "recommended"];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export const isFeaturedMenuItemAvailable = (item: Pick<MenuItem, "is_available" | "is_sold_out">) =>
  item.is_available && item.is_sold_out !== true;

export const normalizeCustomerFeaturedSections = (
  value: unknown,
  items: MenuItem[],
): CustomerFeaturedSections => {
  let storedValue = value;
  if (typeof storedValue === "string") {
    try {
      storedValue = JSON.parse(storedValue);
    } catch {
      storedValue = undefined;
    }
  }
  const storedSections = isRecord(storedValue) ? storedValue : {};
  const availableItems = items.filter(isFeaturedMenuItemAvailable);
  const defaults: CustomerFeaturedSections = {
    chef_favorites: {
      visible: true,
      item_ids: availableItems.filter((item) => item.is_popular).slice(0, 1).map((item) => item.id),
    },
    hot_deals: {
      visible: true,
      item_ids: availableItems.filter((item) => item.is_promo).map((item) => item.id),
    },
    recommended: {
      visible: true,
      item_ids: availableItems.filter((item) => Boolean(item.image_url)).slice(0, 6).map((item) => item.id),
    },
  };
  const knownItemIds = new Set(items.map((item) => item.id));

  return Object.fromEntries(sectionKeys.map((key) => {
    const storedSection = storedSections[key];
    if (!isRecord(storedSection)) return [key, defaults[key]];
    const itemIds = Array.isArray(storedSection.item_ids)
      ? [...new Set(storedSection.item_ids.filter((id): id is number =>
        Number.isSafeInteger(id) && Number(id) > 0 && knownItemIds.has(Number(id)),
      ).map(Number))]
      : defaults[key].item_ids;

    return [key, {
      visible: typeof storedSection.visible === "boolean" ? storedSection.visible : defaults[key].visible,
      item_ids: itemIds,
    }];
  })) as CustomerFeaturedSections;
};

export const selectCustomerFeaturedItems = (
  items: MenuItem[],
  section: CustomerFeaturedSection,
): MenuItem[] => {
  if (!section.visible) return [];
  const itemsById = new Map(items.map((item) => [item.id, item]));
  return section.item_ids
    .map((id) => itemsById.get(id))
    .filter((item): item is MenuItem => Boolean(item && isFeaturedMenuItemAvailable(item)));
};
