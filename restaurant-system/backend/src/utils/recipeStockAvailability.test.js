const assert = require("node:assert/strict");
const test = require("node:test");
const { findRecipeStockShortages } = require("./recipeStockAvailability");

test("allows ordering the final available recipe quantity", () => {
  const shortages = findRecipeStockShortages(
    [{ menu_item_id: 1, quantity: 2 }],
    [{
      menu_item_id: 1,
      inventory_item_id: 10,
      quantity_required: 3,
      usage_conversion: 1,
      current_stock: 6,
      name: "Potatoes",
    }],
  );

  assert.deepEqual(shortages, []);
});

test("aggregates repeated menu items and rejects orders exceeding ingredient stock", () => {
  const shortages = findRecipeStockShortages(
    [
      { menu_item_id: 1, quantity: 2 },
      { menu_item_id: 1, quantity: 1 },
    ],
    [{
      menu_item_id: 1,
      inventory_item_id: 10,
      quantity_required: 2,
      usage_conversion: 1,
      current_stock: 5,
      name: "Potatoes",
      unit: "kg",
    }],
  );

  assert.deepEqual(shortages, [{
    inventoryItemId: 10,
    name: "Potatoes",
    unit: "kg",
    currentStock: 5,
    requiredAmount: 6,
    shortfall: 1,
  }]);
});

test("combines the same inventory requirement across different recipes", () => {
  const shortages = findRecipeStockShortages(
    [
      { menu_item_id: 1, quantity: 1 },
      { menu_item_id: 2, quantity: 1 },
    ],
    [
      {
        menu_item_id: 1,
        inventory_item_id: 10,
        quantity_required: 2,
        usage_conversion: 1,
        current_stock: 2.5,
        name: "Potatoes",
      },
      {
        menu_item_id: 2,
        inventory_item_id: 10,
        quantity_required: 2,
        usage_conversion: 2,
        current_stock: 2.5,
        name: "Potatoes",
      },
    ],
  );

  assert.deepEqual(shortages, [{
    inventoryItemId: 10,
    name: "Potatoes",
    currentStock: 2.5,
    requiredAmount: 3,
    shortfall: 0.5,
  }]);
});
