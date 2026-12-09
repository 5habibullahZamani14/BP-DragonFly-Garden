/*
 * paymentController.js — Business logic for the payment counter.
 *
 * This controller handles everything the payment counter needs: listing
 * unpaid orders, processing payment transactions, adjusting VAT, adding
 * items post-order, and archiving completed orders at end of shift.
 *
 * The central helper in this file is fetchOrderWithPayments, which builds a
 * richer order object than the one returned by orderController — it includes
 * the VAT-inclusive total, a list of payment transactions, and the remaining
 * balance. Almost every function here calls this helper before and after
 * making changes so it can return a fully-computed snapshot to the frontend.
 *
 * All write operations (processPayment, editOrderVAT, addOrderItem, executeArchive)
 * use explicit BEGIN/COMMIT/ROLLBACK transactions because they touch multiple
 * tables atomically.
 */

const db = require("../database/db");
const { createHttpError } = require("../middleware/validation");
const { toCents, calculateBillFromCents } = require("../utils/billingMath");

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

/*
 * fetchOrderWithPayments is the payment-aware equivalent of the orderController's
 * fetchOrderById. It includes VAT and service charge calculations, the full
 * payments list, the total amount paid so far, and the remaining balance.
 *
 * The total_with_vat calculation applies service charge first, then VAT —
 * this is the standard billing formula used in Malaysian F&B establishments.
 * Both rates are stored on the order row so historical records are accurate
 * even if the restaurant later changes its default rates in settings.
 */
const fetchOrderWithPayments = async (orderId) => {
  const order = await get(
    `
      SELECT
        o.id,
        o.table_id,
        t.table_number,
        o.status,
        o.total_price,
        o.billing_adjustment_cents,
        o.vat_rate,
        o.service_charge_rate,
        o.payment_status,
        o.created_at,
        o.customer_archived_at,
        o.kitchen_archived_at,
        o.order_type,
        o.customer_name,
        o.customer_phone,
        o.collection_time,
        o.delivery_address,
        o.daily_ticket_number,
        o.parent_order_id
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

  const payments = await all(
    `
      SELECT
        p.id,
        p.payment_method_id,
        p.amount_paid,
        p.payment_date,
        p.employee_id,
        p.employee_name,
        pm.name AS payment_method
      FROM payments p
      INNER JOIN payment_methods pm ON pm.id = p.payment_method_id
      WHERE p.order_id = ?
      ORDER BY p.payment_date DESC
    `,
    [orderId]
  );

  const totalPaidCents = payments.reduce((sum, payment) => sum + toCents(payment.amount_paid), 0);
  const bill = calculateBillFromCents(
    toCents(order.total_price),
    order.service_charge_rate,
    order.vat_rate,
  );
  const billingAdjustmentCents = Number(order.billing_adjustment_cents) || 0;
  const totalWithVatCents = bill.totalCents + billingAdjustmentCents;
  const remainingCents = Math.max(0, totalWithVatCents - totalPaidCents);

  return {
    ...order,
    items,
    payments,
    total_with_vat: totalWithVatCents / 100,
    service_charge_amount: bill.serviceChargeCents / 100,
    vat_amount: bill.vatCents / 100,
    rounding_amount: (bill.roundingCents + billingAdjustmentCents) / 100,
    total_paid: totalPaidCents / 100,
    remaining: remainingCents / 100
  };
};

const resolveInventoryDeductionSnapshot = async (orderId, item) => {
  const saved = await get(
    "SELECT inventory_deduction_json FROM order_items WHERE id = ? AND order_id = ?",
    [item.id, orderId],
  );
  if (saved && saved.inventory_deduction_json !== null) {
    let snapshot;
    try {
      snapshot = JSON.parse(saved.inventory_deduction_json);
    } catch {
      throw createHttpError(409, `Inventory history for ${item.item_name} is invalid; stock was not changed.`);
    }
    if (!Array.isArray(snapshot) || snapshot.some((ingredient) =>
      !Number.isInteger(ingredient.inventory_item_id)
      || !Number.isFinite(ingredient.amount_per_portion)
      || ingredient.amount_per_portion < 0
    )) {
      throw createHttpError(409, `Inventory history for ${item.item_name} is invalid; stock was not changed.`);
    }
    return snapshot;
  }

  const currentRecipe = await all(
    "SELECT inventory_item_id FROM menu_item_ingredients WHERE menu_item_id = ?",
    [item.menu_item_id],
  );
  const auditRows = await all(
    `SELECT target_id, target_name, details
     FROM grand_archive_logs
     WHERE category = 'INVENTORY' AND action = 'DEDUCT' AND details LIKE ?`,
    [`%"Order":"#${orderId}"%`],
  );
  const matchingDeductions = [];
  for (const row of auditRows) {
    let details;
    try {
      details = JSON.parse(row.details);
    } catch {
      continue;
    }
    if (details.Order !== `#${orderId}`) continue;
    if (Number(details.Menu_Item_Id) === Number(item.menu_item_id)
      || (!details.Menu_Item_Id && details.Recipe === item.item_name)) {
      matchingDeductions.push({ ...row, details });
    }
  }

  if (matchingDeductions.length === 0) {
    if (currentRecipe.length === 0 && auditRows.length === 0) {
      await run(
        "UPDATE order_items SET inventory_deduction_json = '[]' WHERE id = ? AND order_id = ?",
        [item.id, orderId],
      );
      return [];
    }
    throw createHttpError(409, `Cannot safely determine the original ingredient usage for ${item.item_name}; stock was not changed.`);
  }

  const adjustmentRows = await all(
    `SELECT action, old_value, new_value
     FROM payment_logs
     WHERE order_id = ? AND action IN ('order_item_quantity_updated', 'items_split')`,
    [orderId],
  );
  if (adjustmentRows.some((row) => row.action === "items_split")) {
    throw createHttpError(409, `Cannot safely determine the original ingredient usage for ${item.item_name}; stock was not changed.`);
  }
  for (const row of adjustmentRows) {
    if (row.action !== "order_item_quantity_updated") continue;
    try {
      const oldValue = JSON.parse(row.old_value);
      if (Number(oldValue.menu_item_id) === Number(item.menu_item_id)) {
        throw createHttpError(409, `Cannot safely determine the original ingredient usage for ${item.item_name}; stock was not changed.`);
      }
    } catch (error) {
      if (error.statusCode) throw error;
    }
  }

  const nameOnlyRows = matchingDeductions.filter(({ details }) => !details.Menu_Item_Id);
  if (nameOnlyRows.length > 0) {
    const sameNameMenuItems = await all("SELECT id FROM menu_items WHERE name = ?", [item.item_name]);
    if (sameNameMenuItems.length > 1) {
      throw createHttpError(409, `Cannot safely determine the original ingredient usage for ${item.item_name}; stock was not changed.`);
    }
  }

  const matchingOrderItems = await all(
    "SELECT quantity FROM order_items WHERE order_id = ? AND menu_item_id = ?",
    [orderId, item.menu_item_id],
  );
  const originalQuantity = matchingOrderItems.reduce((sum, line) => sum + line.quantity, 0);
  if (originalQuantity <= 0) {
    throw createHttpError(409, `Cannot safely determine the original ingredient usage for ${item.item_name}; stock was not changed.`);
  }

  const totalsByIngredient = new Map();
  for (const row of matchingDeductions) {
    const inventoryItemId = Number(row.target_id);
    const deducted = Number(row.details.Deducted);
    if (!Number.isInteger(inventoryItemId) || !Number.isFinite(deducted) || deducted < 0) {
      throw createHttpError(409, `Inventory history for ${item.item_name} is invalid; stock was not changed.`);
    }
    const current = totalsByIngredient.get(inventoryItemId) || {
      inventory_item_id: inventoryItemId,
      name: row.details.Ingredient || row.target_name,
      total: 0,
    };
    current.total += deducted;
    totalsByIngredient.set(inventoryItemId, current);
  }
  const snapshot = [...totalsByIngredient.values()].map((ingredient) => ({
    inventory_item_id: ingredient.inventory_item_id,
    name: ingredient.name,
    amount_per_portion: ingredient.total / originalQuantity,
  }));
  await run(
    "UPDATE order_items SET inventory_deduction_json = ? WHERE id = ? AND order_id = ?",
    [JSON.stringify(snapshot), item.id, orderId],
  );
  return snapshot;
};

const restoreOrderItemInventory = async (orderId, item, quantity, employee) => {
  const snapshot = await resolveInventoryDeductionSnapshot(orderId, item);
  const restored = [];
  for (const ingredient of snapshot) {
    const amount = ingredient.amount_per_portion * quantity;
    if (amount === 0) continue;
    const update = await run(
      "UPDATE inventory_items SET current_stock = COALESCE(current_stock, 0) + ? WHERE id = ?",
      [amount, ingredient.inventory_item_id],
    );
    if (update.changes !== 1) {
      throw createHttpError(409, `Ingredient ${ingredient.name || ingredient.inventory_item_id} no longer exists; cancellation was not completed.`);
    }
    const details = {
      Restocked: amount,
      Ingredient: ingredient.name,
      Order: `#${orderId}`,
      Order_Item_Id: item.id,
      Cancelled_Quantity: quantity,
    };
    await run(
      `INSERT INTO grand_archive_logs
       (category, action, actor_id, actor_name, target_id, target_name, details)
       VALUES ('INVENTORY', 'RESTOCK', ?, ?, ?, ?, ?)`,
      [
        employee.employee_id || null,
        employee.employee_name || "Payment Counter",
        String(ingredient.inventory_item_id),
        ingredient.name || `Inventory item #${ingredient.inventory_item_id}`,
        JSON.stringify(details),
      ],
    );
    restored.push(details);
  }
  return restored;
};

/* Broadcast helper: optional setter so routes can inject the server's broadcast fn */
let broadcastFn = null;
const setBroadcast = (fn) => { broadcastFn = fn; };
const getBroadcast = () => broadcastFn;

/*
 * processPayment records a payment transaction against an order. It validates
 * that the order is not already fully paid, that the payment method exists,
 * and that the amount is positive and does not exceed the remaining balance.
 * Payment records and balances are normalized to integer cents so settlement
 * status is based on exact equality rather than floating-point tolerances.
 */
const processPayment = async (orderId, paymentData) => {
  const { payment_method_id, amount_paid, employee_id, employee_name } = paymentData;

  await run("BEGIN IMMEDIATE TRANSACTION");

  try {
    const order = await fetchOrderWithPayments(orderId);
    if (!order) {
      throw createHttpError(404, "Order not found");
    }

    if (order.status === "cancelled" || order.payment_status === "paid" || order.payment_status === "cancelled") {
      throw createHttpError(400, "Order is already settled or cancelled");
    }

    const paymentMethod = await get(`SELECT id FROM payment_methods WHERE id = ?`, [payment_method_id]);
    if (!paymentMethod) {
      throw createHttpError(400, "Payment method not found");
    }

    const amountCents = toCents(amount_paid);
    const remainingCents = toCents(order.remaining);
    if (amountCents <= 0 || amountCents > remainingCents) {
      throw createHttpError(400, "Invalid payment amount");
    }
    const amount = amountCents / 100;

    await run(
      `
        INSERT INTO payments (order_id, payment_method_id, amount_paid, employee_id, employee_name)
        VALUES (?, ?, ?, ?, ?)
      `,
      [orderId, payment_method_id, amount, employee_id, employee_name]
    );

    const newTotalPaidCents = toCents(order.total_paid) + amountCents;
    const newRemainingCents = toCents(order.total_with_vat) - newTotalPaidCents;

    const newStatus = newRemainingCents === 0 ? "paid" : "partially_paid";

    if (newStatus === "paid") {
      await run(
        `UPDATE orders SET payment_status = ?, customer_archived_at = CURRENT_TIMESTAMP, kitchen_archived_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [newStatus, orderId]
      );
      await run(
        `INSERT INTO grand_archive_logs (category, action, actor_name, target_id, target_name, details)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ["ORDER", "COMPLETED", employee_name || "Employee", orderId.toString(), `Order #${orderId}`, JSON.stringify({ Total_Bill: `RM ${(newTotalPaidCents / 100).toFixed(2)}`, Status: "Successfully paid in full" })]
      );
    } else {
      await run(
        `UPDATE orders SET payment_status = ? WHERE id = ?`,
        [newStatus, orderId]
      );
    }

    /* Log the payment event to the Grand Archive */
    const methodRow = await get(`SELECT name FROM payment_methods WHERE id = ?`, [payment_method_id]);
    const methodName = methodRow ? methodRow.name : `Method #${payment_method_id}`;
    
    await run(
      `INSERT INTO grand_archive_logs (category, action, actor_name, target_id, target_name, details)
       VALUES (?, ?, ?, ?, ?, ?)`,
      ["ORDER", "PAYMENT", employee_name || "Employee", orderId.toString(), `Order #${orderId}`, JSON.stringify({ Payment_Amount: `RM ${amount.toFixed(2)}`, Method: methodName, New_Status: newStatus.replace('_', ' ') })]
    );

    await run("COMMIT");

    return fetchOrderWithPayments(orderId);
  } catch (error) {
    await run("ROLLBACK");
    throw error;
  }
};

/*
 * splitPayment handles split payment: creates a new child order with selected items,
 * records a payment against the split receipt, removes split items from the original,
 * and returns both the split receipt and the updated parent order.
 */
const splitPayment = async (orderId, paymentData) => {
  const { payment_method_id, split_items, employee_id, employee_name } = paymentData;

  if (!split_items || typeof split_items !== "object" || Object.keys(split_items).length === 0) {
    throw createHttpError(400, "At least one item must be selected for split payment");
  }

  await run("BEGIN IMMEDIATE TRANSACTION");
  try {
    const order = await fetchOrderWithPayments(orderId);
    if (!order) {
      throw createHttpError(404, "Order not found");
    }
    if (order.status === "cancelled" || order.payment_status === "paid" || order.payment_status === "cancelled") {
      throw createHttpError(400, "Only unpaid or partially paid orders can be split");
    }

    const paymentMethod = await get(`SELECT id FROM payment_methods WHERE id = ?`, [payment_method_id]);
    if (!paymentMethod) {
      throw createHttpError(400, "Payment method not found");
    }

    const itemsToSplit = {};
    let splitSubtotalCents = 0;
    for (const [rawItemId, rawQuantity] of Object.entries(split_items)) {
      const itemId = Number(rawItemId);
      const quantity = Number(rawQuantity);
      if (!Number.isSafeInteger(itemId) || itemId <= 0 || !Number.isSafeInteger(quantity) || quantity <= 0) {
        throw createHttpError(400, "Split item IDs and quantities must be positive integers");
      }
      const item = order.items.find((candidate) => candidate.id === itemId);
      if (!item) {
        throw createHttpError(400, `Order item ${itemId} is not part of this order`);
      }
      if (quantity > item.quantity) {
        throw createHttpError(400, `Cannot split ${quantity} of item ${itemId} (only ${item.quantity} available)`);
      }
      itemsToSplit[itemId] = quantity;
      splitSubtotalCents += toCents(item.price_at_order_time) * quantity;
    }

    const splitBill = calculateBillFromCents(
      splitSubtotalCents,
      order.service_charge_rate,
      order.vat_rate,
    );
    const splitTotalWithVat = splitBill.totalCents / 100;

    const remainingSubtotalCents = order.items.reduce((sum, item) => {
      const splitQuantity = itemsToSplit[item.id] || 0;
      return sum + toCents(item.price_at_order_time) * (item.quantity - splitQuantity);
    }, 0);
    const remainingBill = calculateBillFromCents(
      remainingSubtotalCents,
      order.service_charge_rate,
      order.vat_rate,
    );
    const remainingBillingAdjustmentCents =
      toCents(order.total_with_vat) - splitBill.totalCents - remainingBill.totalCents;
    const remainingTotalCents = remainingBill.totalCents + remainingBillingAdjustmentCents;
    const totalPaidCents = toCents(order.total_paid);
    if (totalPaidCents > remainingTotalCents) {
      throw createHttpError(409, "The remaining order would be less than the amount already paid. Refund or reallocate the earlier payment before splitting these items.");
    }

    // Generate split receipt ticket number
    const todayMaxRow = await get(`
      SELECT MAX(daily_ticket_number) AS maxTicket
      FROM (
        SELECT daily_ticket_number FROM orders
        WHERE date(created_at, 'localtime') = date('now', 'localtime')
        UNION ALL
        SELECT daily_ticket_number FROM archived_orders
        WHERE date(created_at, 'localtime') = date('now', 'localtime')
      )
    `);
    const nextTicketNumber = (todayMaxRow && todayMaxRow.maxTicket) ? todayMaxRow.maxTicket + 1 : 1;

    // Create child order for split receipt
    const splitOrderInsert = await run(
      `
        INSERT INTO orders (table_id, status, total_price, payment_status, order_type, parent_order_id, daily_ticket_number, vat_rate, service_charge_rate)
        VALUES (?, ?, ?, 'paid', ?, ?, ?, ?, ?)
      `,
      [order.table_id, "ready", splitSubtotalCents / 100, order.order_type || "DINE_IN", orderId, nextTicketNumber, order.vat_rate, order.service_charge_rate]
    );

    const splitOrderId = splitOrderInsert.lastID;

    // Copy split items to new order (with split quantities)
    for (const [itemId, qtyToSplit] of Object.entries(itemsToSplit)) {
      const item = order.items.find(i => i.id === parseInt(itemId, 10));
      if (!item) continue;

      const inventorySnapshot = await get(
        "SELECT inventory_deduction_json FROM order_items WHERE id = ? AND order_id = ?",
        [item.id, orderId],
      );
      await run(
        `
          INSERT INTO order_items (
            order_id, menu_item_id, quantity, price_at_order_time, notes, options_json,
            inventory_deduction_json
          )
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `,
        [
          splitOrderId,
          item.menu_item_id,
          qtyToSplit,
          item.price_at_order_time,
          item.notes,
          item.options_json,
          inventorySnapshot?.inventory_deduction_json || null,
        ]
      );
    }

    // Record payment against the split receipt order
    await run(
      `
        INSERT INTO payments (order_id, payment_method_id, amount_paid, employee_id, employee_name)
        VALUES (?, ?, ?, ?, ?)
      `,
      [splitOrderId, payment_method_id, splitTotalWithVat, employee_id, employee_name]
    );

    // Update original order: reduce quantities of split items, delete if quantity becomes 0
    for (const [itemId, qtyToSplit] of Object.entries(itemsToSplit)) {
      const item = order.items.find(i => i.id === parseInt(itemId, 10));
      if (!item) continue;

      if (item.quantity === parseInt(qtyToSplit, 10)) {
        // All quantity of this item is being split, delete it
        await run(`DELETE FROM order_items WHERE id = ?`, [itemId]);
      } else {
        // Partial split, reduce quantity
        const newQty = item.quantity - parseInt(qtyToSplit, 10);
        await run(
          `UPDATE order_items SET quantity = ? WHERE id = ?`,
          [newQty, itemId]
        );
      }
    }

    const newTotal = remainingSubtotalCents / 100;
    const newPaymentStatus = totalPaidCents === remainingTotalCents
      ? "paid"
      : totalPaidCents > 0
        ? "partially_paid"
        : "unpaid";

    if (newPaymentStatus === "paid") {
      await run(
        `UPDATE orders SET total_price = ?, billing_adjustment_cents = ?, payment_status = ?, customer_archived_at = CURRENT_TIMESTAMP, kitchen_archived_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [newTotal, remainingBillingAdjustmentCents, newPaymentStatus, orderId]
      );
    } else {
      await run(
        `UPDATE orders SET total_price = ?, billing_adjustment_cents = ?, payment_status = ? WHERE id = ?`,
        [newTotal, remainingBillingAdjustmentCents, newPaymentStatus, orderId]
      );
    }

    // Archive the split receipt immediately
    await run(
      `UPDATE orders SET customer_archived_at = CURRENT_TIMESTAMP, kitchen_archived_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [splitOrderId]
    );

    // Log to grand archive
    const methodRow = await get(`SELECT name FROM payment_methods WHERE id = ?`, [payment_method_id]);
    const methodName = methodRow ? methodRow.name : `Method #${payment_method_id}`;

    await run(
      `INSERT INTO grand_archive_logs (category, action, actor_name, target_id, target_name, details)
       VALUES (?, ?, ?, ?, ?, ?)`,
      ["ORDER", "SPLIT_PAYMENT", employee_name || "Employee", orderId.toString(), `Order #${orderId} → Split Receipt #${splitOrderId}`, JSON.stringify({ Split_Amount: `RM ${splitTotalWithVat.toFixed(2)}`, Method: methodName, Items_Count: Object.keys(itemsToSplit).length })]
    );

    await run(
      `INSERT INTO payment_logs (order_id, action, old_value, new_value, employee_id, employee_name)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        orderId,
        "items_split",
        JSON.stringify(order.items.map(({ id, quantity }) => ({ order_item_id: id, quantity }))),
        JSON.stringify({ split_receipt_id: splitOrderId, split_items: itemsToSplit }),
        employee_id,
        employee_name,
      ]
    );

    await run("COMMIT");

    // Return both orders
    const splitReceipt = await fetchOrderWithPayments(splitOrderId);
    const updatedParent = await fetchOrderWithPayments(orderId);

    return { split_receipt: splitReceipt, parent_order: updatedParent };
  } catch (error) {
    await run("ROLLBACK");
    throw error;
  }
};

const updateOrderItemQuantity = async (orderId, orderItemId, quantity, employee) => {
  const { employee_id, employee_name } = employee;
  let restoredInventory = [];
  await run("BEGIN IMMEDIATE TRANSACTION");

  try {
    const order = await fetchOrderWithPayments(orderId);
    if (!order) {
      throw createHttpError(404, "Order not found");
    }
    if (order.status === "cancelled" || !["unpaid", "partially_paid"].includes(order.payment_status)) {
      throw createHttpError(400, "Only unpaid or partially paid orders can be changed");
    }

    const item = order.items.find((candidate) => candidate.id === orderItemId);
    if (!item) {
      throw createHttpError(404, "Order item not found");
    }
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity >= item.quantity) {
      throw createHttpError(400, "The new quantity must be a non-negative integer lower than the current quantity");
    }

    const remainingSubtotalCents = order.items.reduce((sum, line) => {
      const nextQuantity = line.id === item.id ? quantity : line.quantity;
      return sum + toCents(line.price_at_order_time) * nextQuantity;
    }, 0);
    const nextBill = calculateBillFromCents(
      remainingSubtotalCents,
      order.service_charge_rate,
      order.vat_rate,
    );
    const totalPaidCents = toCents(order.total_paid);
    const adjustedNextBillCents = nextBill.totalCents + (Number(order.billing_adjustment_cents) || 0);
    if (totalPaidCents > adjustedNextBillCents) {
      throw createHttpError(409, "This change would make the order total less than the amount already paid. Refund or reallocate the earlier payment first.");
    }

    restoredInventory = await restoreOrderItemInventory(
      orderId,
      item,
      item.quantity - quantity,
      { employee_id, employee_name },
    );

    if (quantity === 0) {
      await run(`DELETE FROM order_items WHERE id = ? AND order_id = ?`, [item.id, orderId]);
    } else {
      await run(`UPDATE order_items SET quantity = ? WHERE id = ? AND order_id = ?`, [quantity, item.id, orderId]);
    }

    const orderWillBeEmpty = quantity === 0 && order.items.length === 1;
    const newPaymentStatus = totalPaidCents === adjustedNextBillCents
      ? "paid"
      : totalPaidCents > 0
        ? "partially_paid"
        : "unpaid";

    if (orderWillBeEmpty) {
      await run(
        `UPDATE orders
         SET status = 'cancelled', payment_status = 'cancelled',
             customer_archived_at = CURRENT_TIMESTAMP, kitchen_archived_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [orderId]
      );
      await run(
        `INSERT INTO archived_orders
         (original_order_id, table_id, status, total_price, vat_rate, service_charge_rate, payment_status, created_at, daily_ticket_number, parent_order_id, billing_adjustment_cents, order_data)
         VALUES (?, ?, 'cancelled', ?, ?, ?, 'cancelled', ?, ?, ?, ?, ?)`,
        [
          orderId,
          order.table_id,
          order.total_price,
          order.vat_rate,
          order.service_charge_rate,
          order.created_at,
          order.daily_ticket_number,
          order.parent_order_id || null,
          order.billing_adjustment_cents || 0,
          JSON.stringify({ ...order, status: "cancelled", payment_status: "cancelled" }),
        ]
      );
    } else if (newPaymentStatus === "paid") {
      await run(
        `UPDATE orders
         SET total_price = ?, payment_status = ?,
             customer_archived_at = CURRENT_TIMESTAMP, kitchen_archived_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [remainingSubtotalCents / 100, newPaymentStatus, orderId]
      );
    } else {
      await run(
        `UPDATE orders SET total_price = ?, payment_status = ? WHERE id = ?`,
        [remainingSubtotalCents / 100, newPaymentStatus, orderId]
      );
    }

    const oldValue = {
      order_item_id: item.id,
      menu_item_id: item.menu_item_id,
      item_name: item.item_name,
      quantity: item.quantity,
      inventory_restored: restoredInventory,
    };
    const newValue = {
      order_item_id: item.id,
      menu_item_id: item.menu_item_id,
      item_name: item.item_name,
      quantity,
      order_cancelled: orderWillBeEmpty,
      inventory_restored: restoredInventory,
    };
    await run(
      `INSERT INTO payment_logs (order_id, action, old_value, new_value, employee_id, employee_name)
       VALUES (?, 'order_item_quantity_updated', ?, ?, ?, ?)`,
      [orderId, JSON.stringify(oldValue), JSON.stringify(newValue), employee_id, employee_name]
    );
    await run(
      `INSERT INTO grand_archive_logs (category, action, actor_name, target_id, target_name, details)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        "ORDER",
        "ORDER_ITEM_QUANTITY_UPDATED",
        employee_name || "Employee",
        String(orderId),
        `Order #${orderId}: ${item.item_name}`,
        JSON.stringify({ ...oldValue, new_quantity: quantity, order_cancelled: orderWillBeEmpty }),
      ]
    );

    await run("COMMIT");
  } catch (error) {
    await run("ROLLBACK");
    throw error;
  }

  const updatedOrder = await fetchOrderWithPayments(orderId);
  const broadcast = getBroadcast();
  if (broadcast && updatedOrder) {
    broadcast({ type: "ORDER_STATUS_UPDATE", payload: updatedOrder });
    if (restoredInventory.length > 0) {
      broadcast({ type: "MENU_UPDATE", payload: { reason: "order_inventory_restored" } });
    }
  }
  return updatedOrder;
};

const cancelOrder = async (orderId, employee = {}) => {
  await run("BEGIN IMMEDIATE TRANSACTION");
  let restoredInventory = [];

  try {
    const order = await fetchOrderWithPayments(orderId);
    if (!order) {
      throw createHttpError(404, "Order not found");
    }
    if (order.status === "cancelled" || order.payment_status !== "unpaid") {
      throw createHttpError(400, "Only unpaid orders can be cancelled");
    }

    for (const item of order.items) {
      restoredInventory = restoredInventory.concat(
        await restoreOrderItemInventory(orderId, item, item.quantity, employee),
      );
    }

    const cancelledOrder = {
      ...order,
      status: "cancelled",
      payment_status: "cancelled",
    };
    await run(
      `UPDATE orders
       SET status = 'cancelled', payment_status = 'cancelled',
           customer_archived_at = CURRENT_TIMESTAMP, kitchen_archived_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [orderId],
    );
    await run(
      `INSERT INTO archived_orders
       (original_order_id, table_id, status, total_price, vat_rate, service_charge_rate,
        payment_status, created_at, daily_ticket_number, parent_order_id, billing_adjustment_cents, order_data)
       VALUES (?, ?, 'cancelled', ?, ?, ?, 'cancelled', ?, ?, ?, ?, ?)`,
      [
        orderId,
        order.table_id,
        order.total_price,
        order.vat_rate,
        order.service_charge_rate,
        order.created_at,
        order.daily_ticket_number,
        order.parent_order_id || null,
        order.billing_adjustment_cents || 0,
        JSON.stringify(cancelledOrder),
      ],
    );
    await run(
      `INSERT INTO grand_archive_logs
       (category, action, actor_id, actor_name, target_id, target_name, details)
       VALUES ('STAFF', 'ORDER_CANCELLED', ?, ?, ?, ?, ?)`,
      [
        employee.employee_id || null,
        employee.employee_name || "Payment Counter",
        String(orderId),
        `Order #${orderId}`,
        JSON.stringify({
          order_id: orderId,
          previous_status: order.status,
          payment_status: order.payment_status,
          inventory_restored: restoredInventory,
        }),
      ],
    );

    await run("COMMIT");
  } catch (error) {
    await run("ROLLBACK");
    throw error;
  }

  return { inventoryRestored: restoredInventory.length > 0 };
};

/* getPaymentMethods returns the list of accepted payment methods. */
const getPaymentMethods = async (req, res) => {
  const methods = await all(`SELECT id, name FROM payment_methods ORDER BY id ASC`);
  res.json(methods);
};

/*
 * listOrdersByPaymentStatus is a shared helper used by getUnpaidOrders and
 * getPaidOrders. It fetches all orders matching any of the given payment
 * statuses and returns them with their payment details attached.
 */
const listOrdersByPaymentStatus = async (statuses) => {
  const placeholders = statuses.map(() => "?").join(", ");
  const rows = await all(
    `
      SELECT id
      FROM orders
      WHERE payment_status IN (${placeholders})
      ORDER BY created_at DESC, id DESC
    `,
    statuses
  );

  return Promise.all(rows.map((row) => fetchOrderWithPayments(row.id)));
};

/* getUnpaidOrders returns all orders that still have an outstanding balance. */
const getUnpaidOrders = async (req, res) => {
  const orders = await listOrdersByPaymentStatus(["unpaid", "partially_paid"]);
  res.json(orders.filter(Boolean));
};

/* getPaidOrders returns all orders that have been fully settled. */
const getPaidOrders = async (req, res) => {
  const orders = await listOrdersByPaymentStatus(["paid"]);
  res.json(orders.filter(Boolean));
};

/* getOrderPayments returns just the payments array for a specific order. */
const getOrderPayments = async (req, res) => {
  const order = await fetchOrderWithPayments(req.params.orderId);

  if (!order) {
    throw createHttpError(404, "Order not found");
  }

  res.json(order.payments);
};

/*
 * editOrderVAT allows the payment counter to adjust the VAT rate on an order.
 * The old and new values are recorded in payment_logs so the manager can see
 * exactly what was changed and who changed it.
 */
const editOrderVAT = async (req, res) => {
  const { vat_rate, employee_id, employee_name } = req.body;
  const orderId = req.params.orderId;
  const existingOrder = await fetchOrderWithPayments(orderId);

  if (!existingOrder) {
    throw createHttpError(404, "Order not found");
  }

  await run("BEGIN TRANSACTION");

  try {
    await run(`UPDATE orders SET vat_rate = ? WHERE id = ?`, [vat_rate, orderId]);
    await run(
      `
        INSERT INTO payment_logs (order_id, action, old_value, new_value, employee_id, employee_name)
        VALUES (?, ?, ?, ?, ?, ?)
      `,
      [orderId, "vat_updated", String(existingOrder.vat_rate), String(vat_rate), employee_id, employee_name]
    );
    await run("COMMIT");
  } catch (error) {
    await run("ROLLBACK");
    throw error;
  }

  res.json(await fetchOrderWithPayments(orderId));
};

/*
 * addOrderItem adds an extra item to an existing order from the payment counter.
 * The order total is recalculated after insertion. If the order was previously
 * marked "paid", adding a new item resets the payment_status to "partially_paid"
 * because the customer now owes more money.
 */
const addOrderItem = async (req, res) => {
  const { menu_item_id, quantity, notes, employee_id, employee_name } = req.body;
  const orderId = req.params.orderId;
  const order = await fetchOrderWithPayments(orderId);

  if (!order) {
    throw createHttpError(404, "Order not found");
  }

  const menuItem = await get(
    `SELECT id, name, price, is_available, is_promo, promo_affects_price, promo_discount_percent FROM menu_items WHERE id = ?`,
    [menu_item_id]
  );

  if (!menuItem) {
    throw createHttpError(404, "Menu item not found");
  }

  if (!menuItem.is_available) {
    throw createHttpError(400, `${menuItem.name} is currently unavailable`);
  }

  let basePrice = menuItem.price;
  if (menuItem.is_promo && menuItem.promo_affects_price && menuItem.promo_discount_percent) {
    const discountFactor = (100 - menuItem.promo_discount_percent) / 100;
    basePrice = menuItem.price * discountFactor;
  }

  const toCents = (val) => Math.round(Number(val) * 100);
  const lineTotalCents = toCents(basePrice) * quantity;
  const nextTotal = (toCents(order.total_price) + lineTotalCents) / 100;

  await run("BEGIN TRANSACTION");

  try {
    const recipeIngredients = await all(
      `SELECT m.inventory_item_id, m.quantity_required, i.usage_conversion, i.name
       FROM menu_item_ingredients m
       JOIN inventory_items i ON m.inventory_item_id = i.id
       WHERE m.menu_item_id = ?`,
      [menu_item_id]
    );
    const inventoryDeduction = recipeIngredients.map((ingredient) => ({
      inventory_item_id: ingredient.inventory_item_id,
      name: ingredient.name,
      amount_per_portion: ingredient.quantity_required / (ingredient.usage_conversion || 1.0),
    }));

    await run(
      `
        INSERT INTO order_items (
          order_id, menu_item_id, quantity, price_at_order_time, notes, inventory_deduction_json
        )
        VALUES (?, ?, ?, ?, ?, ?)
      `,
      [orderId, menu_item_id, quantity, basePrice, notes, JSON.stringify(inventoryDeduction)]
    );

    for (const ing of recipeIngredients) {
      const amountToDeduct = (ing.quantity_required * quantity) / (ing.usage_conversion || 1.0);
      await run(
        `UPDATE inventory_items SET current_stock = current_stock - ? WHERE id = ?`,
        [amountToDeduct, ing.inventory_item_id]
      );

      if (ing.name) {
        await run(
          `INSERT INTO grand_archive_logs (category, action, actor_name, target_id, target_name, details)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            "INVENTORY",
            "DEDUCT",
            "System (Payment Counter)",
            ing.inventory_item_id.toString(),
            ing.name,
            JSON.stringify({ Deducted: amountToDeduct, Ingredient: ing.name, Menu_Item_Id: menu_item_id, Order: `#${orderId}` })
          ]
        );
      }
    }

    /*
     * Reset payment_status to "partially_paid" if it was already "paid",
     * because the order total has now increased.
     */
    await run(
      `UPDATE orders SET total_price = ?, payment_status = CASE WHEN payment_status = 'paid' THEN 'partially_paid' ELSE payment_status END WHERE id = ?`,
      [nextTotal, orderId]
    );
    await run(
      `
        INSERT INTO payment_logs (order_id, action, old_value, new_value, employee_id, employee_name)
        VALUES (?, ?, ?, ?, ?, ?)
      `,
      [orderId, "item_added", null, JSON.stringify({ menu_item_id, quantity, notes }), employee_id, employee_name]
    );
    await run("COMMIT");
  } catch (error) {
    await run("ROLLBACK");
    throw error;
  }

  const updatedOrder = await fetchOrderWithPayments(orderId);

  // Broadcast the order update so payment counters refresh
  const broadcast = getBroadcast();
  if (broadcast && updatedOrder) {
    try {
      console.log(`[paymentController] broadcasting ORDER_STATUS_UPDATE for order ${orderId}`);
      broadcast({ type: "ORDER_STATUS_UPDATE", payload: updatedOrder });
      broadcast({ type: "MENU_UPDATE", payload: { reason: "order_inventory" } });
      console.log(`[paymentController] broadcast succeeded for order ${orderId}`);
    } catch (e) {
      // non-fatal: continue to return the updated order
      console.error("Broadcast failed after addOrderItem", e);
    }
  } else {
    console.log(`[paymentController] no broadcast function available for ORDER_STATUS_UPDATE (order ${orderId})`);
  }

  res.status(201).json(updatedOrder);
};

/*
 * executeArchive moves all "paid" orders into the archived_orders table and
 * deletes them from the live orders table. The order data is serialised to JSON
 * before deletion so the full record is preserved even after the orders are gone.
 * This function is called both from archivePaidOrders (manual trigger) and from
 * the nightly scheduler in server.js.
 */
const executeArchive = async () => {
  const paidOrders = await listOrdersByPaymentStatus(["paid"]);
  const ordersToArchive = paidOrders.filter(Boolean);

  await run("BEGIN TRANSACTION");

  try {
    for (const order of ordersToArchive) {
      await run(
        `
          INSERT INTO archived_orders (original_order_id, table_id, status, total_price, vat_rate, service_charge_rate, payment_status, created_at, daily_ticket_number, parent_order_id, billing_adjustment_cents, order_data)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          order.id,
          order.table_id,
          order.status,
          order.total_price,
          order.vat_rate,
          order.service_charge_rate,
          order.payment_status,
          order.created_at,
          order.daily_ticket_number,
          order.parent_order_id || null,
          order.billing_adjustment_cents || 0,
          JSON.stringify(order)
        ]
      );
    }

    // Pro Way: Resolve N+1 query by doing a single bulk delete instead of deleting one by one in the loop
    if (ordersToArchive.length > 0) {
      const placeholders = ordersToArchive.map(() => "?").join(",");
      const ids = ordersToArchive.map(o => o.id);
      await run(`DELETE FROM orders WHERE id IN (${placeholders})`, ids);
    }

    await run("COMMIT");
  } catch (error) {
    await run("ROLLBACK");
    throw error;
  }

  return ordersToArchive.length;
};

/* 
 * forceArchiveLeftovers finds any orders created before today and forcibly moves 
 * them to the Grand Archive (archived_orders table). This ensures the system 
 * always starts the new working day with a clean slate.
 */
const forceArchiveLeftovers = async () => {
  const rows = await all(`SELECT id FROM orders WHERE date(created_at, 'localtime') < date('now', 'localtime')`);
  if (rows.length === 0) return 0;
  
  const leftoverOrders = await Promise.all(rows.map(r => fetchOrderWithPayments(r.id)));
  
  await run("BEGIN TRANSACTION");
  try {
    for (const order of leftoverOrders) {
      if (!order) continue;
      await run(
        `
          INSERT INTO archived_orders (original_order_id, table_id, status, total_price, vat_rate, service_charge_rate, payment_status, created_at, daily_ticket_number, parent_order_id, billing_adjustment_cents, order_data)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          order.id,
          order.table_id,
          order.status,
          order.total_price,
          order.vat_rate,
          order.service_charge_rate,
          order.payment_status,
          order.created_at,
          order.daily_ticket_number,
          order.parent_order_id || null,
          order.billing_adjustment_cents || 0,
          JSON.stringify(order)
        ]
      );
    }

    if (leftoverOrders.length > 0) {
      const validOrders = leftoverOrders.filter(Boolean);
      if (validOrders.length > 0) {
        const placeholders = validOrders.map(() => "?").join(",");
        const ids = validOrders.map(o => o.id);
        await run(`DELETE FROM orders WHERE id IN (${placeholders})`, ids);
      }
    }
    await run("COMMIT");
  } catch (error) {
    await run("ROLLBACK");
    throw error;
  }
  
  return leftoverOrders.length;
};

/* archivePaidOrders is the HTTP handler that calls executeArchive and returns the count. */
const archivePaidOrders = async (req, res) => {
  const archived_count = await executeArchive();
  res.json({ archived_count });
};

/* getArchivedOrders returns the full archive list, most recent first. */
const getArchivedOrders = async (req, res) => {
  const orders = await all(
    `
      SELECT id, original_order_id, table_id, status, total_price, vat_rate, service_charge_rate, payment_status, created_at, archived_at, daily_ticket_number, order_data
      FROM archived_orders
      ORDER BY archived_at DESC, id DESC
    `
  );
  res.json(orders);
};

module.exports = {
  getPaymentMethods,
  getUnpaidOrders,
  getPaidOrders,
  processPayment,
  splitPayment,
  editOrderVAT,
  addOrderItem,
  updateOrderItemQuantity,
  getOrderPayments,
  archivePaidOrders,
  getArchivedOrders,
  executeArchive,
  forceArchiveLeftovers,
  fetchOrderWithPayments,
  cancelOrder,
  setBroadcast
};
