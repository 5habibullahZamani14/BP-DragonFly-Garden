const findRecipeStockShortages = (items, recipeIngredients) => {
  const quantitiesByMenuItemId = new Map();
  for (const item of items) {
    const menuItemId = Number(item.menu_item_id);
    const quantity = Number(item.quantity);
    quantitiesByMenuItemId.set(
      menuItemId,
      (quantitiesByMenuItemId.get(menuItemId) || 0) + quantity,
    );
  }

  const requirementsByInventoryItemId = new Map();
  for (const ingredient of recipeIngredients) {
    const orderedQuantity = quantitiesByMenuItemId.get(Number(ingredient.menu_item_id)) || 0;
    if (orderedQuantity === 0) continue;

    const inventoryItemId = Number(ingredient.inventory_item_id);
    const usageConversion = Number(ingredient.usage_conversion) || 1;
    const quantityRequired = Number(ingredient.quantity_required);
    const currentStock = Number(ingredient.current_stock);
    if (!Number.isFinite(quantityRequired) || quantityRequired < 0 || !Number.isFinite(currentStock)) {
      throw new Error(`Could not verify available stock for ${ingredient.name || "a recipe ingredient"}.`);
    }
    const requiredAmount = (quantityRequired * orderedQuantity) / usageConversion;
    const existing = requirementsByInventoryItemId.get(inventoryItemId);
    if (existing) {
      existing.requiredAmount += requiredAmount;
    } else {
      requirementsByInventoryItemId.set(inventoryItemId, {
        inventoryItemId,
        name: ingredient.name,
        ...(ingredient.unit ? { unit: ingredient.unit } : {}),
        currentStock,
        requiredAmount,
      });
    }
  }

  return [...requirementsByInventoryItemId.values()]
    .filter(({ currentStock, requiredAmount }) => currentStock + 1e-9 < requiredAmount)
    .map((shortage) => ({
      ...shortage,
      shortfall: shortage.requiredAmount - shortage.currentStock,
    }));
};

module.exports = { findRecipeStockShortages };
