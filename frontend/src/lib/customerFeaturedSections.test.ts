import { describe, expect, it } from "vitest";
import type { MenuItem } from "@/lib/api";
import {
  normalizeCustomerFeaturedSections,
  selectCustomerFeaturedItems,
} from "./customerFeaturedSections";

const makeItem = (overrides: Partial<MenuItem> & Pick<MenuItem, "id">): MenuItem => ({
  id: overrides.id,
  name: `Item ${overrides.id}`,
  description: "",
  price: 10,
  category_id: 1,
  category_name: "Mains",
  image_url: `/item-${overrides.id}.jpg`,
  is_available: true,
  is_popular: false,
  is_promo: false,
  promo_label: null,
  promo_affects_price: false,
  promo_discount_percent: null,
  ...overrides,
});

describe("customer featured sections", () => {
  it("uses available flagged items as defaults and skips sold-out products", () => {
    const items = [
      makeItem({ id: 1, is_popular: true }),
      makeItem({ id: 2, is_popular: true, is_available: false, is_sold_out: true }),
      makeItem({ id: 3, is_promo: true }),
      makeItem({ id: 4, image_url: null }),
    ];

    const sections = normalizeCustomerFeaturedSections(undefined, items);

    expect(sections.chef_favorites.item_ids).toEqual([1]);
    expect(sections.hot_deals.item_ids).toEqual([3]);
    expect(sections.recommended.item_ids).toEqual([1, 3]);
  });

  it("uses manager-selected order, honors hidden sections, and filters sold-out items", () => {
    const items = [
      makeItem({ id: 1 }),
      makeItem({ id: 2, is_available: false, is_sold_out: true }),
      makeItem({ id: 3 }),
    ];
    const sections = normalizeCustomerFeaturedSections({
      chef_favorites: { visible: true, item_ids: [3, 2, 1, 3, 999] },
      hot_deals: { visible: false, item_ids: [1] },
      recommended: { visible: true, item_ids: [2] },
    }, items);

    expect(selectCustomerFeaturedItems(items, sections.chef_favorites).map((item) => item.id)).toEqual([3, 1]);
    expect(selectCustomerFeaturedItems(items, sections.hot_deals)).toEqual([]);
    expect(selectCustomerFeaturedItems(items, sections.recommended)).toEqual([]);
  });
});
