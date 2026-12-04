/*
 * orderController.js — Business logic for all order operations.
 *
 * This controller handles the complete order lifecycle: creation, status
 * updates, archiving, and retrieval in various formats for the different
 * views (customer, payment counter, management). The most important function here
 * is createOrder, which uses a database transaction to ensure that the order
 * row and all its item rows are written atomically — if any insert fails,
 * the whole order is rolled back so the database never ends up in a partial state.
 *
 * A few design decisions worth noting:
 *   - Inventory is deducted at order creation time, not when the order is served.
 *     This was the simplest approach that gives the manager useful stock tracking.
 *   - Order status can be updated at two levels: the overall order status
 *     (queue/preparing/ready) and individual item statuses. The overall status
 *     is automatically derived from the item statuses by deriveOrderStatus.
 *   - "Archiving" is a soft operation: it just timestamps two nullable columns
 *     (customer_archived_at and kitchen_archived_at). The order data stays in
 *     the database so the payment counter can still access it.
 */

const db = require("../database/db");
const { createHttpError } = require("../middleware/validation");
const { findRecipeStockShortages } = require("../utils/recipeStockAvailability");

const LARGE_ORDER_CONFIRMATION = "APPROVE LARGE ORDER";
const STOCK_SHORTAGE_CONFIRMATION = "APPROVE ORDER WITH STOCK SHORTAGE";

/* Standard Promise wrappers for the three SQLite operations used in this file. */
const all = (sql, params = []) =>
  new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(rows);
    });
  });

const get = (sql, params = []) =>
  new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(row);
    });
  });

const run = (sql, params = []) =>
  new Promise((resolve, reject) => {
    db.run(sql, params, function runCallback(err) {
      if (err) {
        reject(err);
        return;
      }
      resolve(this);
    });
  });

const findRecipeStockShortagesForItems = async (items) => {
  const menuItemIds = [...new Set(items.map((item) => item.menu_item_id))];
  if (menuItemIds.length === 0) return [];

  const placeholders = menuItemIds.map(() => "?").join(", ");
  const recipeIngredients = await all(
    `SELECT m.menu_item_id, m.inventory_item_id, m.quantity_required,
            i.usage_conversion, i.current_stock, i.name, i.unit
     FROM menu_item_ingredients m
     JOIN inventory_items i ON m.inventory_item_id = i.id
     WHERE m.menu_item_id IN (${placeholders})`,
    menuItemIds,
  );
  return findRecipeStockShortages(items, recipeIngredients);
};

/*
 * fetchOrderById is a shared helper used by almost every function in this file.
 * It fetches a single order with all its items in one consistent shape. Having
 * this helper means every function that returns order data returns the same
 * structure, so the frontend only needs to handle one format.
 */
const fetchOrderById = async (orderId) => {
  const order = await get(
    `
      SELECT
        o.id,
        o.table_id,
        t.table_number,
        o.status,
        o.customer_archived_at,
        o.total_price,
        o.created_at,
        o.daily_ticket_number,
        o.order_type,
        o.customer_name,
        o.customer_phone,
        o.collection_time,
        o.delivery_address,
        o.vat_rate,
        o.service_charge_rate,
        o.order_remarks,
        (o.total_price * (1 + o.service_charge_rate) * (1 + o.vat_rate)) AS total_with_vat
      FROM orders o
      INNER JOIN tables t ON t.id = o.table_id
      WHERE o.id = ?
    `,
    [orderId]
  );

  if (!order) {
    return null;
  }

  const items = await all(
    `
      SELECT
        oi.id,
        oi.menu_item_id,
        oi.quantity,
        oi.price_at_order_time,
        oi.notes,
        oi.item_status,
        oi.options_json,
        mi.name AS item_name,
        mi.description AS item_description
      FROM order_items oi
      INNER JOIN menu_items mi ON mi.id = oi.menu_item_id
      WHERE oi.order_id = ?
      ORDER BY oi.id ASC
    `,
    [orderId]
  );


  return {
    ...order,
    items
  };
};

/*
 * createOrder handles the full order creation flow inside a SQLite transaction.
 * The steps are:
 *   1. Verify the table exists.
 *   2. Fetch all referenced menu items in one query and build a lookup map.
 *   3. Validate that every item is available.
 *   4. Calculate the total price.
 *   5. Insert the order row.
 *   6. Insert each order_item row.
 *   7. For each item, deduct its ingredients from inventory and log the deduction.
 *   8. Commit the transaction and return the full order object.
 * If any step throws, the transaction is rolled back.
 */
const createOrder = async (orderData, approvalOptions = null) => {
  let {
    table_id: tableId,
    items,
    order_type = 'DINE_IN',
    customer_name = null,
    customer_phone = null,
    collection_time = null,
    delivery_address = null,
    parent_order_id = null,
    order_remarks = null
  } = orderData;
  const table = await get(`SELECT id, table_number FROM tables WHERE id = ?`, [tableId]);

  if (!table) {
    throw createHttpError(404, "Table not found");
  }

  // Smart Detection: if the table name implies takeaway, automatically set order_type
  if (table.table_number && /(takeaway|counter|to[- ]?go)/i.test(table.table_number)) {
    if (!orderData.order_type || orderData.order_type === 'DINE_IN') {
      order_type = 'TAKEAWAY';
    }
  }

  /* Fetch all referenced menu items in a single query using an IN clause. */
  const uniqueMenuItemIds = [...new Set(items.map((item) => item.menu_item_id))];
  const placeholders = uniqueMenuItemIds.map(() => "?").join(", ");
  const menuItems = await all(
    `
      SELECT mi.id, mi.name, mi.price, c.name AS category, mi.is_available, mi.is_promo, mi.promo_affects_price, mi.promo_discount_percent
      FROM menu_items mi
      INNER JOIN categories c ON mi.category_id = c.id
      WHERE mi.id IN (${placeholders})
    `,
    uniqueMenuItemIds
  );

  /* Build a Map for O(1) lookup of each menu item during the order insertion loop. */
  const menuItemMap = new Map(menuItems.map((item) => [item.id, item]));

  /* Validate availability before opening the transaction. */
  for (const item of items) {
    const menuItem = menuItemMap.get(item.menu_item_id);

    if (!menuItem) {
      throw createHttpError(404, "Menu item not found");
    }

    if (!menuItem.is_available) {
      throw createHttpError(409, `${menuItem.name} is currently unavailable`);
    }
  }

  const modifierAssignments = await all(
    `SELECT ima.menu_item_id, ima.modifier_group_id, mg.name, mg.is_required, mg.is_multi_select
     FROM item_modifier_assignments ima
     JOIN modifier_groups mg ON mg.id = ima.modifier_group_id
     WHERE ima.menu_item_id IN (${placeholders})`,
    uniqueMenuItemIds
  );
  const assignmentsByItem = new Map();
  const assignedGroupIds = [...new Set(modifierAssignments.map((row) => row.modifier_group_id))];
  for (const assignment of modifierAssignments) {
    const groups = assignmentsByItem.get(assignment.menu_item_id) || new Map();
    groups.set(assignment.modifier_group_id, assignment);
    assignmentsByItem.set(assignment.menu_item_id, groups);
  }

  const modifierOptions = assignedGroupIds.length
    ? await all(
        `SELECT id, group_id, label, price_delta FROM modifier_options
         WHERE group_id IN (${assignedGroupIds.map(() => "?").join(",")})`,
        assignedGroupIds
      )
    : [];
  const modifierOptionsById = new Map(modifierOptions.map((option) => [option.id, option]));

  for (const item of items) {
    const menuItem = menuItemMap.get(item.menu_item_id);
    const groups = assignmentsByItem.get(item.menu_item_id) || new Map();
    const selectionsByGroup = new Map();
    const canonicalOptions = [];

    for (const selection of item.options || []) {
      const group = groups.get(selection.groupId);
      if (!group) {
        throw createHttpError(400, `Selected modifier group is not available for ${menuItem.name}.`);
      }

      const option = modifierOptionsById.get(selection.optionId);
      if (!option || option.group_id !== selection.groupId) {
        throw createHttpError(400, `Selected modifier option is not valid for ${menuItem.name}.`);
      }

      const selectedCount = selectionsByGroup.get(selection.groupId) || 0;
      if (!Number(group.is_multi_select) && selectedCount > 0) {
        throw createHttpError(400, `${group.name} allows only one option.`);
      }
      selectionsByGroup.set(selection.groupId, selectedCount + 1);
      canonicalOptions.push({
        groupId: selection.groupId,
        groupName: group.name,
        optionId: option.id,
        optionLabel: option.label,
        priceDelta: Number(option.price_delta)
      });
    }

    for (const group of groups.values()) {
      if (group.is_required && !selectionsByGroup.has(group.modifier_group_id)) {
        throw createHttpError(400, `Please select an option for ${group.name}.`);
      }
    }
    item.options = canonicalOptions;
  }

  await run("BEGIN TRANSACTION");

  try {
    if (approvalOptions?.approvalRequestId) {
      const approvalRequest = await get(
        "SELECT status FROM order_approval_requests WHERE id = ?",
        [approvalOptions.approvalRequestId],
      );
      if (!approvalRequest || approvalRequest.status !== "pending") {
        const error = createHttpError(409, "This large-order request has already been resolved.");
        error.code = "ORDER_APPROVAL_ALREADY_RESOLVED";
        throw error;
      }
    }

    const currentMenuItems = await all(
      `SELECT id, name, is_available FROM menu_items WHERE id IN (${placeholders})`,
      uniqueMenuItemIds,
    );
    const currentMenuItemsById = new Map(currentMenuItems.map((item) => [item.id, item]));
    for (const item of items) {
      const currentMenuItem = currentMenuItemsById.get(item.menu_item_id);
      if (!currentMenuItem || !currentMenuItem.is_available) {
        throw createHttpError(409, `${menuItemMap.get(item.menu_item_id).name} is currently unavailable`);
      }
    }

    const shortages = await findRecipeStockShortagesForItems(items);
    if (approvalOptions) {
      const requiredConfirmation = shortages.length > 0
        ? STOCK_SHORTAGE_CONFIRMATION
        : LARGE_ORDER_CONFIRMATION;
      if (approvalOptions.confirmationText !== requiredConfirmation) {
        const error = createHttpError(
          409,
          shortages.length > 0
            ? "Ingredients are insufficient. Review the shortages and explicitly confirm the stock override."
            : "This large order requires explicit staff confirmation.",
          { shortages, requiredConfirmation },
        );
        error.code = "ORDER_APPROVAL_CONFIRMATION_REQUIRED";
        throw error;
      }
    } else if (shortages.length > 0) {
      const error = createHttpError(
        409,
        `Not enough ${shortages[0].name} in stock to fulfill this order.`,
        { shortages },
      );
      error.code = "INSUFFICIENT_RECIPE_STOCK";
      throw error;
    }

    /* Pro Way: Convert to integer cents to prevent IEEE-754 floating point precision errors.
     * Each item's effective price = base price + sum of selected option price_deltas. */
    const additionalPriceCents = items.reduce((total, item) => {
      const menuItem = menuItemMap.get(item.menu_item_id);
      
      let basePrice = menuItem.price;
      if (menuItem.is_promo && menuItem.promo_affects_price && menuItem.promo_discount_percent) {
        const discountFactor = (100 - menuItem.promo_discount_percent) / 100;
        basePrice = menuItem.price * discountFactor;
      }

      const baseCents = Math.round(basePrice * 100);
      const optionDeltaCents = (item.options || []).reduce(
        (sum, opt) => sum + Math.round((opt.priceDelta || 0) * 100), 0
      );
      return total + (baseCents + optionDeltaCents) * item.quantity;
    }, 0);
    const additionalPrice = additionalPriceCents / 100;


    let orderId;
    let isAddOn = false;

    let activeOrder = null;
    if (parent_order_id) {
      activeOrder = await get(`SELECT id, total_price, table_id, order_type FROM orders WHERE id = ? AND payment_status = 'unpaid'`, [parent_order_id]);
      if (activeOrder) {
        tableId = activeOrder.table_id;
        order_type = activeOrder.order_type;
      }
    } else if (order_type === 'DINE_IN' && tableId !== 999) {
      activeOrder = await get(`SELECT id, total_price FROM orders WHERE table_id = ? AND payment_status = 'unpaid'`, [tableId]);
    }

    if (activeOrder) {
      isAddOn = true;
      orderId = activeOrder.id;
      const newTotal = (Math.round(activeOrder.total_price * 100) + additionalPriceCents) / 100;
      await run(`UPDATE orders SET total_price = ?, status = 'queue' WHERE id = ?`, [newTotal, orderId]);
    } else {
      /* Fetch current tax settings to stamp onto this order at creation time. */
      const sstEnabledRow = await get(`SELECT value FROM restaurant_settings WHERE key = 'sst_enabled'`);
      const sstRateRow = await get(`SELECT value FROM restaurant_settings WHERE key = 'sst_rate'`);
      const scEnabledRow = await get(`SELECT value FROM restaurant_settings WHERE key = 'service_charge_enabled'`);
      const scRateRow = await get(`SELECT value FROM restaurant_settings WHERE key = 'service_charge_rate'`);

      const effectiveVatRate = (sstEnabledRow?.value === 'true') ? parseFloat(sstRateRow?.value || '0.06') : 0;
      const effectiveServiceChargeRate = (scEnabledRow?.value === 'true') ? parseFloat(scRateRow?.value || '0.10') : 0;

      /* Generate the daily ticket number (resets to 1 each day) */
      const todayMaxRow = await get(`SELECT MAX(daily_ticket_number) as maxTicket FROM orders WHERE date(created_at, 'localtime') = date('now', 'localtime')`);
      const nextTicketNumber = (todayMaxRow && todayMaxRow.maxTicket) ? todayMaxRow.maxTicket + 1 : 1;

      /* Insert the parent order row with status "queue". */
      const orderInsert = await run(
        `
          INSERT INTO orders (table_id, status, total_price, payment_status, order_type, customer_name, customer_phone, collection_time, delivery_address, daily_ticket_number, vat_rate, service_charge_rate, order_remarks)
          VALUES (?, ?, ?, 'unpaid', ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [tableId, "queue", additionalPrice, order_type, customer_name, customer_phone, collection_time, delivery_address, nextTicketNumber, effectiveVatRate, effectiveServiceChargeRate, order_remarks]
      );
      orderId = orderInsert.lastID;
    }

    /* Automatically log this crucial order event in the Grand Archive */
    const dayOfWeek = new Date().toLocaleDateString('en-MY', { weekday: 'long' });
    const timeOfDay = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    const itemNames = items.map(item => {
      const mi = menuItemMap.get(item.menu_item_id);
      const isDrink = mi.category?.toLowerCase() === 'drinks' || mi.category?.toLowerCase() === 'drink';
      return `${item.quantity}x ${mi.name} (${isDrink ? 'Drink' : 'Food'})`;
    }).join(", ");

    const logDetails = JSON.stringify({
      Day: dayOfWeek,
      Time: timeOfDay,
      Table: table.table_number || 'N/A',
      Order_Type: order_type,
      Items: itemNames,
      Bill_Amount: `RM ${additionalPrice.toFixed(2)}`
    });

    await run(
      `INSERT INTO grand_archive_logs (category, action, actor_name, target_id, target_name, details)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        "ORDER",
        isAddOn ? "ADD_ITEMS" : "CREATE",
        "System (Customer Order)",
        orderId.toString(),
        `Order #${orderId} (Table: ${table.table_number || 'N/A'})`,
        logDetails
      ]
    );

    const insertedOrderItems = [];

    /* Insert each item and deduct its ingredients from inventory. */
    for (const item of items) {
      const menuItem = menuItemMap.get(item.menu_item_id);

      /* Compute effective price = base price + sum of selected option price_deltas */
      let basePrice = menuItem.price;
      if (menuItem.is_promo && menuItem.promo_affects_price && menuItem.promo_discount_percent) {
        const discountFactor = (100 - menuItem.promo_discount_percent) / 100;
        basePrice = menuItem.price * discountFactor;
      }

      const optionDeltaCents = (item.options || []).reduce(
        (sum, opt) => sum + Math.round((opt.priceDelta || 0) * 100), 0
      );
      const effectivePriceCents = Math.round(basePrice * 100) + optionDeltaCents;
      const effectivePrice = effectivePriceCents / 100;

      const optionsJson = item.options && item.options.length > 0
        ? JSON.stringify(item.options.map(o => ({
            group: o.groupName,
            option: o.optionLabel,
            delta: o.priceDelta || 0
          })))
        : null;

      const itemInsert = await run(
        `
          INSERT INTO order_items (order_id, menu_item_id, quantity, price_at_order_time, notes, options_json)
          VALUES (?, ?, ?, ?, ?, ?)
        `,
        [orderId, item.menu_item_id, item.quantity, effectivePrice, item.notes, optionsJson]
      );

      insertedOrderItems.push({
        id: itemInsert.lastID,
        menu_item_id: item.menu_item_id,
        quantity: item.quantity,
        price_at_order_time: effectivePrice,
        notes: item.notes,
        options_json: optionsJson,
        item_name: menuItem.name,
      });


      /*
       * Deduct ingredients from inventory. If no recipe is defined for a menu
       * item, this loop simply has no rows to iterate and nothing is deducted.
       */
      const ingredients = await all(
        `SELECT m.inventory_item_id, m.quantity_required, i.usage_conversion, i.name 
         FROM menu_item_ingredients m
         JOIN inventory_items i ON m.inventory_item_id = i.id
         WHERE m.menu_item_id = ?`,
        [item.menu_item_id]
      );

      for (const ing of ingredients) {
        const amountToDeduct = (ing.quantity_required * item.quantity) / (ing.usage_conversion || 1.0);
        await run(
          "UPDATE inventory_items SET current_stock = current_stock - ? WHERE id = ?",
          [amountToDeduct, ing.inventory_item_id]
        );

        /* Log the deduction in the central audit log so the manager can see it. */
        if (ing.name) {
          await run(
            `INSERT INTO grand_archive_logs (category, action, actor_id, actor_name, target_id, target_name, details)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
              "INVENTORY",
              "DEDUCT",
              approvalOptions?.actor?.id || null,
              approvalOptions?.actor?.name || (approvalOptions ? "Payment Counter" : "System (Customer Order)"),
              ing.inventory_item_id.toString(), ing.name,
              JSON.stringify({ Deducted: amountToDeduct, Ingredient: ing.name, Recipe: menuItem.name, Order: `#${orderId}` })
            ]
          );
        }
      }
    }

    if (approvalOptions?.approvalRequestId) {
      const updatedRequest = await run(
        `UPDATE order_approval_requests
            SET status = 'approved',
                order_id = ?,
                reviewed_at = CURRENT_TIMESTAMP,
                reviewed_by_id = ?,
                reviewed_by_name = ?
          WHERE id = ? AND status = 'pending'`,
        [
          orderId,
          approvalOptions.actor?.id || null,
          approvalOptions.actor?.name || null,
          approvalOptions.approvalRequestId,
        ],
      );
      if (updatedRequest.changes !== 1) {
        const error = createHttpError(409, "This large-order request has already been resolved.");
        error.code = "ORDER_APPROVAL_ALREADY_RESOLVED";
        throw error;
      }

      await run(
        `INSERT INTO grand_archive_logs (category, action, actor_id, actor_name, target_id, target_name, details)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          "ORDER",
          "LARGE_ORDER_APPROVED",
          approvalOptions.actor?.id || null,
          approvalOptions.actor?.name || "Payment Counter",
          String(approvalOptions.approvalRequestId),
          `Order #${orderId}`,
          JSON.stringify({
            order_id: orderId,
            request_id: approvalOptions.approvalRequestId,
            items: items.map((item) => ({
              menu_item_id: item.menu_item_id,
              quantity: item.quantity,
            })),
            stock_shortages: shortages,
            stock_override: shortages.length > 0,
          }),
        ],
      );
    }

    await run("COMMIT");

    const fullOrder = await fetchOrderById(orderId);
    return { order: fullOrder, isAddOn, newItems: insertedOrderItems };
  } catch (transactionError) {
    try {
      await run("ROLLBACK");
    } catch (rollbackError) {
      console.error("Rollback failed:", rollbackError.message || rollbackError);
    }

    throw transactionError;
  }
};

/* getOrder returns a single order by ID, throwing if it does not exist. */
const getOrder = async (orderId) => {
  const order = await fetchOrderById(orderId);

  if (!order) {
    throw createHttpError(404, "Order not found");
  }

  return order;
};

/*
 * getOrders returns a filtered list of orders. It is used by the management
 * dashboard. The WHERE 1=1 trick allows optional AND clauses to be appended
 * cleanly without checking whether a WHERE keyword has already been used.
 */
const getOrders = async (filters) => {
  const { table_id: tableId, status } = filters;

  let query = `
    SELECT
      o.id,
      o.table_id,
      t.table_number,
      o.status,
      o.total_price,
      o.created_at,
      o.order_type,
      o.customer_name,
      o.customer_phone,
      o.collection_time,
      o.delivery_address,
      COUNT(oi.id) AS item_count
    FROM orders o
    INNER JOIN tables t ON t.id = o.table_id
    LEFT JOIN order_items oi ON oi.order_id = o.id
    WHERE 1 = 1
  `;
  const params = [];

  if (tableId) {
    query += ` AND o.table_id = ?`;
    params.push(tableId);
  }

  if (status) {
    query += ` AND o.status = ?`;
    params.push(status);
  }

  query += `
    GROUP BY o.id, o.table_id, t.table_number, o.status, o.total_price, o.created_at
    ORDER BY o.created_at DESC, o.id DESC
  `;

  return all(query, params);
};

/*
 * updateOrderStatus updates an order's overall status. The transition is not
 * currently enforced against STATUS_TRANSITIONS (that validation happens in the
 * route middleware) so this function simply writes the new status and returns
 * the refreshed order.
 */
const updateOrderStatus = async (orderId, newStatus, role) => {
  const existingOrder = await get(`SELECT id, status FROM orders WHERE id = ?`, [orderId]);

  if (!existingOrder) {
    throw new Error("Order not found");
  }

  await run(`UPDATE orders SET status = ? WHERE id = ?`, [newStatus, orderId]);
  await run(`UPDATE order_items SET item_status = ? WHERE order_id = ?`, [newStatus, orderId]);

  return fetchOrderById(orderId);
};

/*
 * getActiveTableOrders fetches all orders for a table that are still active
 * (not customer-archived). The customer view calls this on load to restore
 * any in-progress orders the customer placed earlier in their visit.
 */
const getActiveTableOrders = async (tableId) => {
  const rows = await all(
    `SELECT id FROM orders
     WHERE table_id = ? AND status IN ('queue','preparing','ready') AND customer_archived_at IS NULL
     ORDER BY created_at ASC`,
    [tableId]
  );
  const orders = await Promise.all(rows.map(r => fetchOrderById(r.id)));
  return orders.filter(Boolean);
};

/*
 * deriveOrderStatus calculates the overall order status from the statuses of
 * its individual items. The rules are:
 *   - All items ready → ready
 *   - All items in queue → queue
 *   - Any other combination → preparing
 * A null item_status is treated as "queue" for backwards compatibility.
 */
const deriveOrderStatus = (itemStatuses) => {
  const normalized = itemStatuses.map(s => s || "queue");
  if (normalized.every(s => s === "ready")) return "ready";
  if (normalized.every(s => s === "queue")) return "queue";
  return "preparing";
};

/*
 * updateItemStatus updates one item's status within an order and then
 * automatically recomputes and updates the order's overall status from
 * the new set of item statuses. A history record is inserted if the overall
 * status changes as a result.
 */
const updateItemStatus = async (orderId, itemId, newStatus) => {
  const validStatuses = ["queue", "preparing", "ready"];
  if (!validStatuses.includes(newStatus)) throw new Error(`Invalid status: ${newStatus}`);

  await run(`UPDATE order_items SET item_status = ? WHERE id = ? AND order_id = ?`,
    [newStatus, itemId, orderId]);

  /* Recalculate overall order status from all items. */
  const items = await all(`SELECT item_status FROM order_items WHERE order_id = ?`, [orderId]);
  const derived = deriveOrderStatus(items.map(i => i.item_status));

  const current = await get(`SELECT status FROM orders WHERE id = ?`, [orderId]);
  if (current && current.status !== derived) {
    await run(`UPDATE orders SET status = ? WHERE id = ?`, [derived, orderId]);
    await run(`INSERT INTO order_status_history (order_id, status, changed_by) VALUES (?, ?, ?)`,
      [orderId, derived, "kitchen-item-advance"]);
  }

  return fetchOrderById(orderId);
};

/* customerArchiveOrder timestamps the customer_archived_at column to dismiss an order. */
const customerArchiveOrder = async (orderId) => {
  await run(`UPDATE orders SET customer_archived_at = CURRENT_TIMESTAMP WHERE id = ?`, [orderId]);
  return fetchOrderById(orderId);
};

/* getCustomerArchivedOrdersForTable returns the last 30 dismissed orders for a table. */
const getCustomerArchivedOrdersForTable = async (tableId) => {
  const rows = await all(
    `SELECT id FROM orders
     WHERE table_id = ? AND customer_archived_at IS NOT NULL
     ORDER BY customer_archived_at DESC
     LIMIT 30`,
    [tableId]
  );
  const orders = await Promise.all(rows.map(r => fetchOrderById(r.id)));
  return orders.filter(Boolean);
};

/*
 * archiveYesterdaysOrders runs on server startup and at 01:30 each night.
 * It automatically archives any "ready" orders that were created before today
 * and were never manually archived. This prevents stale orders from previous
 * days from appearing in the active order views when staff arrive in the morning.
 */
const archiveYesterdaysOrders = async () => {
  try {
    await run(
      `UPDATE orders
       SET kitchen_archived_at = CURRENT_TIMESTAMP,
           customer_archived_at = CURRENT_TIMESTAMP
       WHERE status = 'ready'
         AND customer_archived_at IS NULL
         AND date(created_at, 'localtime') < date('now', 'localtime')`
    );
    console.log("[archive] End-of-day archival complete for previous days.");
  } catch (e) {
    console.error("[archive] archiveYesterdaysOrders failed:", e.message);
  }
};

const archiveStaffAssistanceRequests = async () => {
  try {
    const result = await run(
      `UPDATE staff_assistance_requests
       SET archived_at = CURRENT_TIMESTAMP
       WHERE archived_at IS NULL
         AND date(requested_at, 'localtime') < date('now', 'localtime')`
    );
    return result.changes || 0;
  } catch (e) {
    console.error("[archive] archiveStaffAssistanceRequests failed:", e.message);
    return 0;
  }
};

/* markOrderPaid sets the payment_status to paid and archives the order. */
const markOrderPaid = async (orderId) => {
  await run("BEGIN TRANSACTION");
  try {
    await run("UPDATE orders SET payment_status = 'paid', customer_archived_at = CURRENT_TIMESTAMP, kitchen_archived_at = CURRENT_TIMESTAMP WHERE id = ?", [orderId]);
    await run(
      `INSERT INTO order_status_history (order_id, status, changed_by) VALUES (?, 'paid', 'Cashier')`,
      [orderId]
    );
    await run("COMMIT");
  } catch (err) {
    await run("ROLLBACK");
    throw err;
  }
};

module.exports = {
  LARGE_ORDER_CONFIRMATION,
  STOCK_SHORTAGE_CONFIRMATION,
  createOrder,
  findRecipeStockShortagesForItems,
  getOrder,
  getOrders,
  updateOrderStatus,
  getActiveTableOrders,
  updateItemStatus,
  customerArchiveOrder,
  getCustomerArchivedOrdersForTable,
  archiveYesterdaysOrders,
  archiveStaffAssistanceRequests,
  markOrderPaid
};
