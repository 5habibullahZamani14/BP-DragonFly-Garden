/*
 * paymentRoutes.js — HTTP routes for the payment counter.
 *
 * All routes here are restricted to employees authenticated with a payment
 * counter JWT token (requirePaymentToken). GET /payments/methods remains public
 * so the payment counter UI can load the list of accepted payment options
 * before the employee has authenticated.
 *
 * Like orderRoutes, this file is a factory that accepts the broadcast function
 * so it can push a NEW_PAYMENT WebSocket event whenever a payment is processed,
 * allowing the payment counter and management views to reflect the updated payment
 * status without a page reload.
 */

const express = require("express");
const menuController = require("../controllers/menuController");
const {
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
  getArchivedOrders
} = require("../controllers/paymentController");
const {
  asyncHandler,
  createHttpError,
  validatePaymentCreation,
  validateSplitPayment,
  validateVATEdit,
  validateAddItem,
  validateOrderIdParam,
  validateOrderItemIdParam,
  validateOrderItemQuantity
} = require("../middleware/validation");
const { requirePaymentToken } = require("../middleware/jwt-auth");

const paymentRoutes = (broadcast) => {
  const router = express.Router();

  /*
   * GET /payments/methods
   * Returns the list of accepted payment methods (Cash, Card, eWallet, etc.).
   * This is intentionally public so the payment counter UI can load the list
   * before the employee has authenticated.
   */
  router.get("/methods", asyncHandler(getPaymentMethods));

  /*
   * GET /payments/unpaid
   * Returns all orders that have not been fully paid yet. The payment counter
   * uses this to build its main working list of pending orders.
   */
  router.get("/unpaid", requirePaymentToken, asyncHandler(getUnpaidOrders));

  /*
   * GET /payments/paid
   * Returns orders that have been fully paid during the current working session.
   * The payment counter uses this to review completed transactions.
   */
  router.get("/paid", requirePaymentToken, asyncHandler(getPaidOrders));

  /*
   * PATCH /payments/menu-items/:id/availability
   * Payment-counter staff may change only the manual customer-facing availability flag.
   */
  router.patch("/menu-items/:id/availability", requirePaymentToken, asyncHandler(async (req, res) => {
    const body = req.body;
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length !== 1 ||
      typeof body.is_available !== "boolean"
    ) {
      throw createHttpError(400, "Provide only an is_available boolean.");
    }

    const result = await menuController.setMenuItemAvailability(
      req.params.id,
      body.is_available,
    );
    broadcast({ type: "MENU_UPDATE", payload: { reason: "menu_availability", ...result } });
    res.json({ success: true, ...result });
  }));

  /*
   * POST /payments/:orderId/payments
   * Records a payment transaction against an order. The body must include
   * payment_method_id, amount_paid, employee_id, and employee_name.
   * A NEW_PAYMENT WebSocket event is broadcast after a successful payment.
   */
  router.post("/:orderId/payments", requirePaymentToken, validateOrderIdParam, validatePaymentCreation, asyncHandler(async (req, res) => {
    const payment = await processPayment(req.params.orderId, req.body);
    broadcast({ type: "NEW_PAYMENT", payload: payment });
    res.status(201).json(payment);
  }));

  /*
   * POST /payments/:orderId/split
   * Processes a split payment: creates a separate child order for split items,
   * records a payment against the split receipt, and removes split items from parent.
   * Returns both the split receipt and the updated parent order.
   */
  router.post("/:orderId/split", requirePaymentToken, validateOrderIdParam, validateSplitPayment, asyncHandler(async (req, res) => {
    const result = await splitPayment(req.params.orderId, req.body);
    broadcast({ type: "NEW_PAYMENT", payload: result.split_receipt });
    broadcast({ type: "ORDER_STATUS_UPDATE", payload: result.parent_order });
    res.status(201).json(result);
  }));

  /*
   * GET /payments/:orderId/payments
   * Returns all payment transactions recorded against a specific order.
   * Used to show the payment history panel for an order at the counter.
   */
  router.get("/:orderId/payments", requirePaymentToken, validateOrderIdParam, asyncHandler(getOrderPayments));

  /*
   * PATCH /payments/:orderId/vat
   * Adjusts the VAT rate applied to a specific order. The body must include
   * vat_rate (0–1), employee_id, and employee_name. This action is logged.
   */
  router.patch("/:orderId/vat", requirePaymentToken, validateOrderIdParam, validateVATEdit, asyncHandler(editOrderVAT));

  /*
   * POST /payments/:orderId/items
   * Adds an extra menu item to an existing order at the counter — for example,
   * if a customer decides to order dessert after the original order was placed.
   * Inventory is deducted automatically when the item is added.
   */
  router.post("/:orderId/items", requirePaymentToken, validateOrderIdParam, validateAddItem, asyncHandler(async (req, res) => {
    const result = await addOrderItem(req, res);
    // addOrderItem already returns the updated order in the controller; if it did,
    // broadcasting happens inside the controller via setBroadcast. We simply
    // forward the response here. If addOrderItem didn't handle broadcast, we'd
    // broadcast here instead.
    return result;
  }));

  /*
   * PATCH /payments/:orderId/items/:orderItemId
   * Decreases a submitted line's quantity (use quantity 0 to remove that line).
   */
  router.patch(
    "/:orderId/items/:orderItemId",
    requirePaymentToken,
    validateOrderIdParam,
    validateOrderItemIdParam,
    validateOrderItemQuantity,
    asyncHandler(async (req, res) => {
      const order = await updateOrderItemQuantity(
        Number(req.params.orderId),
        Number(req.params.orderItemId),
        req.body.quantity,
        req.body,
      );
      res.json(order);
    })
  );

  /*
   * POST /payments/archive
   * Moves all fully-paid orders from the live orders table into archived_orders.
   * The payment counter calls this at the end of each shift to clear the board.
   */
  router.post("/archive", requirePaymentToken, asyncHandler(archivePaidOrders));

  /*
   * GET /payments/archived
   * Returns the list of archived (completed and paid) orders for review.
   */
  router.get("/archived", requirePaymentToken, asyncHandler(getArchivedOrders));

  return router;
};

module.exports = paymentRoutes;
