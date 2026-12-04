/*
 * validation.js — Input validation middleware and global error handling.
 *
 * I centralised all request validation here so that the route files and
 * controllers stay focused on their business logic and do not repeat the
 * same input-checking code. Each exported validate* function is a standard
 * Express middleware: it sanitises and checks the request, then either
 * calls next() to continue or calls next(error) to jump straight to the
 * global error handler at the bottom of this file.
 *
 * The two most important exports are:
 *   asyncHandler  — wraps any async route handler so that thrown errors
 *                   are automatically forwarded to Express's error handling
 *                   chain instead of crashing the process.
 *   errorHandler  — the final Express error middleware that formats all
 *                   errors into a consistent JSON response.
 */

/* Valid order status values, used by multiple validators. */
const ORDER_STATUSES = ["queue", "preparing", "ready"];
const { redactSensitiveData, redactText } = require("./secretRedaction");

/* Hard limits to protect against abusive or malformed requests. */
const MAX_ORDER_ITEMS = 25;
const MAX_ITEM_QUANTITY = 99;
const MAX_APPROVAL_REQUEST_QUANTITY = 1000;
const MAX_NOTES_LENGTH = 250;
const MAX_SELECTED_OPTIONS_PER_ITEM = 50;
const ORDER_TYPES = ["DINE_IN", "TAKEAWAY", "PICKUP", "DELIVERY", "COUNTER"];
const { normalizeTableQrCode } = require("../utils/tableQrCode");


/*
 * createHttpError builds an Error object with a statusCode property.
 * Express's error handler (below) reads statusCode to decide which HTTP
 * status to send. This is a lightweight alternative to bringing in an
 * http-errors library dependency.
 */
const createHttpError = (statusCode, message, details) => {
  const error = new Error(message);
  error.statusCode = statusCode;

  if (details !== undefined) {
    error.details = details;
  }

  return error;
};

/*
 * asyncHandler wraps an async route handler function so that any Promise
 * rejection inside it is passed to Express's next() function. Without this
 * wrapper, an unhandled rejection in an async handler would leave the request
 * hanging without a response.
 */
const asyncHandler = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

/*
 * sanitizeNotes cleans and validates a free-text notes field. It trims
 * whitespace, collapses internal whitespace runs to single spaces, enforces
 * the character limit, and converts empty strings and nullish values to null
 * so the database stores a clean NULL instead of an empty string.
 */
const sanitizeNotes = (notes) => {
  if (notes === undefined || notes === null || notes === "") {
    return null;
  }

  if (typeof notes !== "string") {
    throw createHttpError(400, "Notes must be a string.");
  }

  const sanitized = notes.trim().replace(/\s+/g, " ");

  if (sanitized.length > MAX_NOTES_LENGTH) {
    throw createHttpError(400, `Notes must be ${MAX_NOTES_LENGTH} characters or less.`);
  }

  return sanitized || null;
};

/*
 * toPositiveInteger converts any value to a positive integer, returning null
 * if the value is not a valid positive integer. This is used throughout the
 * validators to normalise IDs and quantities that arrive as strings from the
 * request body or URL parameters.
 */
const toPositiveInteger = (value) => {
  const numericValue = Number(value);

  if (!Number.isSafeInteger(numericValue) || numericValue <= 0) {
    return null;
  }

  return numericValue;
};

/*
 * validateOrderCreation checks and sanitises the body of a POST /orders request.
 * It validates that table_id is a positive integer, that items is a non-empty
 * array within the size limit, and that each item has a valid menu_item_id and
 * quantity. It also aggregates duplicate menu_item_id entries so the database
 * never receives two rows for the same item in one order.
 */
const createOrderValidator = (maxItemQuantity) => (req, res, next) => {
  const tableId = toPositiveInteger(req.body?.table_id);
  const rawParentOrderId = req.body?.parent_order_id;
  const hasParentOrderId = rawParentOrderId !== undefined && rawParentOrderId !== null && rawParentOrderId !== "";
  const parentOrderId = hasParentOrderId ? toPositiveInteger(rawParentOrderId) : null;
  const items = req.body?.items;

  if (!tableId) {
    return next(createHttpError(400, "Invalid table_id. Must be a positive integer."));
  }

  if (hasParentOrderId && !parentOrderId) {
    return next(createHttpError(400, "Invalid parent_order_id. Must be a positive integer."));
  }

  if (!Array.isArray(items) || items.length === 0) {
    return next(createHttpError(400, "Items array is required and must contain at least one item."));
  }

  if (items.length > MAX_ORDER_ITEMS) {
    return next(createHttpError(400, `Orders may contain at most ${MAX_ORDER_ITEMS} line items.`));
  }

  try {
    /*
     * I use a Map keyed by menu_item_id to accumulate quantities across
     * duplicate entries. If the same item appears twice in the request,
     * their quantities are summed and the first item's notes are kept.
     */
    const aggregatedItems = new Map();
 
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const menuItemId = toPositiveInteger(item?.menu_item_id);
      const quantity = toPositiveInteger(item?.quantity);
 
      if (!menuItemId) {
        throw createHttpError(400, `Item ${index + 1}: Invalid menu_item_id. Must be a positive integer.`);
      }
 
      if (!quantity) {
        throw createHttpError(400, `Item ${index + 1}: Invalid quantity. Must be a positive integer.`);
      }
 
      if (quantity > maxItemQuantity) {
        throw createHttpError(400, `Item ${index + 1}: Quantity must be ${maxItemQuantity} or less.`);
      }
 
      const notes = sanitizeNotes(item?.notes);
      
      if (item?.options !== undefined && !Array.isArray(item.options)) {
        throw createHttpError(400, `Item ${index + 1}: options must be an array.`);
      }
      const rawOptions = item?.options || [];
      if (rawOptions.length > MAX_SELECTED_OPTIONS_PER_ITEM) {
        throw createHttpError(400, `Item ${index + 1}: too many selected options.`);
      }
      const options = rawOptions.map((option, optionIndex) => {
        const groupId = toPositiveInteger(option?.groupId);
        const optionId = toPositiveInteger(option?.optionId);
        if (!groupId || !optionId) {
          throw createHttpError(400, `Item ${index + 1}, option ${optionIndex + 1}: valid groupId and optionId are required.`);
        }
        return { groupId, optionId };
      });
      const optionIds = new Set(options.map((option) => `${option.groupId}:${option.optionId}`));
      if (optionIds.size !== options.length) {
        throw createHttpError(400, `Item ${index + 1}: duplicate options are not allowed.`);
      }
      
      const optionsKey = options
        .map(o => `${o.groupId}_${o.optionId}`)
        .sort()
        .join(",");
      const aggregationKey = `${menuItemId}_${optionsKey}`;
 
      const existing = aggregatedItems.get(aggregationKey);
 
      if (existing) {
        const combinedQuantity = existing.quantity + quantity;
 
        if (combinedQuantity > maxItemQuantity) {
          throw createHttpError(
            400,
            `Menu item ${menuItemId}: Combined quantity must be ${maxItemQuantity} or less.`
          );
        }
 
        aggregatedItems.set(aggregationKey, {
          ...existing,
          quantity: combinedQuantity,
          notes: existing.notes || notes
        });
        continue;
      }
 
      aggregatedItems.set(aggregationKey, {
        menu_item_id: menuItemId,
        quantity,
        notes,
        options
      });
    }
 
    /* Replace the raw request body with the cleaned, validated version. */
    const orderType = String(req.body?.order_type || "DINE_IN").trim().toUpperCase();
    if (!ORDER_TYPES.includes(orderType)) {
      throw createHttpError(400, `order_type must be one of: ${ORDER_TYPES.join(", ")}.`);
    }
    req.body = {
      table_id: tableId,
      order_type: orderType,
      customer_name: req.body?.customer_name || null,
      customer_phone: req.body?.customer_phone || null,
      collection_time: req.body?.collection_time || null,
      delivery_address: req.body?.delivery_address || null,
      parent_order_id: parentOrderId,
      items: [...aggregatedItems.values()]
    };

    next();
  } catch (error) {
    next(error);
  }
};

const validateOrderCreation = createOrderValidator(MAX_ITEM_QUANTITY);
const validateOrderApprovalRequest = createOrderValidator(MAX_APPROVAL_REQUEST_QUANTITY);

/*
 * validateStatusUpdate checks that the request body contains a valid status
 * string for a PATCH /orders/:id/status request. It normalises to lowercase
 * so staff do not have to worry about capitalisation.
 */
const validateStatusUpdate = (req, res, next) => {
  const rawStatus = req.body?.status;

  if (typeof rawStatus !== "string" || !rawStatus.trim()) {
    return next(createHttpError(400, "Status is required in the request body."));
  }

  const status = rawStatus.trim().toLowerCase();

  if (!ORDER_STATUSES.includes(status)) {
    return next(createHttpError(400, `Invalid status. Must be one of: ${ORDER_STATUSES.join(", ")}`));
  }

  req.body.status = status;
  next();
};

/*
 * validateOrderIdParam validates the :id or :orderId URL parameter.
 * It converts the string from the URL to a positive integer and writes it
 * back so controllers always receive a clean numeric string.
 */
const validateOrderIdParam = (req, res, next) => {
  const rawOrderId = req.params?.id ?? req.params?.orderId;
  const orderId = toPositiveInteger(rawOrderId);

  if (!orderId) {
    return next(createHttpError(400, "Valid order ID is required."));
  }

  if (req.params?.id !== undefined) {
    req.params.id = String(orderId);
  }

  if (req.params?.orderId !== undefined) {
    req.params.orderId = String(orderId);
  }

  next();
};

const validateOrderItemIdParam = (req, res, next) => {
  const orderItemId = toPositiveInteger(req.params?.orderItemId);
  if (!orderItemId) {
    return next(createHttpError(400, "Valid order item ID is required."));
  }
  req.params.orderItemId = String(orderItemId);
  next();
};

const validateOrderItemQuantity = (req, res, next) => {
  const rawQuantity = req.body?.quantity;
  const quantity = Number(rawQuantity);
  const employeeId = req.body?.employee_id?.toString().trim();
  const employeeName = req.body?.employee_name?.toString().trim();

  if (
    (typeof rawQuantity !== "number" && typeof rawQuantity !== "string") ||
    (typeof rawQuantity === "string" && !/^(0|[1-9]\d*)$/.test(rawQuantity.trim())) ||
    !Number.isSafeInteger(quantity) ||
    quantity < 0 ||
    quantity > MAX_ITEM_QUANTITY
  ) {
    return next(createHttpError(400, `Quantity must be an integer from 0 to ${MAX_ITEM_QUANTITY}.`));
  }
  if (!employeeId || !employeeName) {
    return next(createHttpError(400, "Employee ID and name are required."));
  }

  req.body = { quantity, employee_id: employeeId, employee_name: employeeName };
  next();
};

/*
 * validateOrderQuery sanitises the optional query parameters that can be
 * passed to GET /orders: table_id and status. Both are optional, but if
 * present they must be valid values.
 */
const validateOrderQuery = (req, res, next) => {
  const sanitizedQuery = {};

  if (req.query.table_id !== undefined) {
    const tableId = toPositiveInteger(req.query.table_id);

    if (!tableId) {
      return next(createHttpError(400, "table_id must be a positive integer."));
    }

    sanitizedQuery.table_id = String(tableId);
  }

  if (req.query.status !== undefined) {
    if (typeof req.query.status !== "string" || !req.query.status.trim()) {
      return next(createHttpError(400, "status must be a non-empty string."));
    }

    const status = req.query.status.trim().toLowerCase();

    if (!ORDER_STATUSES.includes(status)) {
      return next(createHttpError(400, `status must be one of: ${ORDER_STATUSES.join(", ")}`));
    }

    sanitizedQuery.status = status;
  }

  req.query = sanitizedQuery;
  next();
};

/*
 * validateQrCodeParam accepts only random table QR credentials. Customer
 * sessions are currently bootstrapped with POST /tables/qr/session instead.
 */
const validateQrCodeParam = (req, res, next) => {
  const qrCode = normalizeTableQrCode(req.params?.qrCode);
  if (!qrCode) {
    return next(createHttpError(400, "Invalid QR code format."));
  }

  req.params.qrCode = qrCode;
  next();
};

/*
 * validatePaymentCreation validates the body of a POST payment request.
 * It requires a payment method, a positive amount, and the employee's
 * ID and name so the payment is attributable in the logs.
 */
const validatePaymentCreation = (req, res, next) => {
  const paymentMethodId = toPositiveInteger(req.body?.payment_method_id);
  const amountPaid = Number(req.body?.amount_paid);
  const employeeId = req.body?.employee_id?.toString().trim();
  const employeeName = req.body?.employee_name?.toString().trim();

  if (!paymentMethodId) {
    return next(createHttpError(400, "Valid payment_method_id is required."));
  }

  if (!amountPaid || amountPaid <= 0) {
    return next(createHttpError(400, "Valid amount_paid is required."));
  }

  if (!employeeId || !employeeName) {
    return next(createHttpError(400, "Employee ID and name are required."));
  }

  req.body = {
    payment_method_id: paymentMethodId,
    amount_paid: amountPaid,
    employee_id: employeeId,
    employee_name: employeeName
  };

  next();
};

/*
 * validateVATEdit validates a VAT rate change request. The rate must be
 * between 0 and 1 (representing 0% to 100%), and the employee making
 * the change must be identified.
 */
const validateVATEdit = (req, res, next) => {
  const vatRate = Number(req.body?.vat_rate);
  const employeeId = req.body?.employee_id?.toString().trim();
  const employeeName = req.body?.employee_name?.toString().trim();

  if (vatRate === null || vatRate === undefined || vatRate < 0 || vatRate > 1) {
    return next(createHttpError(400, "Valid VAT rate (0-1) is required."));
  }

  if (!employeeId || !employeeName) {
    return next(createHttpError(400, "Employee ID and name are required for VAT changes."));
  }

  req.body = {
    vat_rate: vatRate,
    employee_id: employeeId,
    employee_name: employeeName
  };

  next();
};

/*
 * validateAddItem validates a request to add an extra item to an existing
 * order at the payment counter. The employee must be identified because
 * this action is logged in the audit trail.
 */
const validateAddItem = (req, res, next) => {
  const menuItemId = toPositiveInteger(req.body?.menu_item_id);
  const quantity = toPositiveInteger(req.body?.quantity);
  const notes = sanitizeNotes(req.body?.notes);
  const employeeId = req.body?.employee_id?.toString().trim();
  const employeeName = req.body?.employee_name?.toString().trim();

  if (!menuItemId) {
    return next(createHttpError(400, "Valid menu_item_id is required."));
  }

  if (!quantity) {
    return next(createHttpError(400, "Valid quantity is required."));
  }

  if (!employeeId || !employeeName) {
    return next(createHttpError(400, "Employee ID and name are required."));
  }

  req.body = {
    menu_item_id: menuItemId,
    quantity,
    notes,
    employee_id: employeeId,
    employee_name: employeeName
  };

  next();
};

/*
 * validateSplitPayment validates a split payment request.
 * It requires a payment method, a split_items object (itemId -> quantity), and employee info.
 */
const validateSplitPayment = (req, res, next) => {
  const paymentMethodId = toPositiveInteger(req.body?.payment_method_id);
  const splitItems = req.body?.split_items;
  const employeeId = req.body?.employee_id?.toString().trim();
  const employeeName = req.body?.employee_name?.toString().trim();

  if (!paymentMethodId) {
    return next(createHttpError(400, "Valid payment_method_id is required."));
  }

  if (!splitItems || typeof splitItems !== "object" || Object.keys(splitItems).length === 0) {
    return next(createHttpError(400, "split_items object with at least one item is required."));
  }

  const validatedSplitItems = {};
  for (const [itemId, qty] of Object.entries(splitItems)) {
    const parsedId = toPositiveInteger(itemId);
    const parsedQty = toPositiveInteger(qty);
    if (parsedId === null || parsedQty === null) {
      return next(createHttpError(400, "All item IDs and quantities must be valid positive integers."));
    }
    validatedSplitItems[parsedId] = parsedQty;
  }

  if (!employeeId || !employeeName) {
    return next(createHttpError(400, "Employee ID and name are required."));
  }

  req.body = {
    payment_method_id: paymentMethodId,
    split_items: validatedSplitItems,
    employee_id: employeeId,
    employee_name: employeeName
  };

  next();
};

/*
 * notFoundHandler is registered after all route groups and generates a 404
 * error for any request that did not match any defined route. It passes the
 * error to errorHandler below.
 */
const notFoundHandler = (req, res, next) => {
  next(createHttpError(404, `Route not found: ${req.method} ${req.path}`));
};

/*
 * errorHandler is the global error-handling middleware. Express recognises it
 * as an error handler because it has four parameters (err, req, res, next).
 * It must be registered last in server.js after all other middleware.
 *
 * It handles three specific error types specially:
 *   entity.parse.failed — malformed JSON in the request body
 *   SQLITE_CONSTRAINT    — a database unique/foreign-key constraint violation
 * Everything else uses the statusCode set by createHttpError, defaulting to 500.
 */
const errorHandler = (err, req, res, next) => {
  console.error("Request failed:", redactText(err && err.message ? err.message : "Unknown error"));

  if (err.type === "entity.parse.failed") {
    return res.status(400).json({
      error: "Malformed JSON request body.",
      timestamp: new Date().toISOString()
    });
  }

  if (err.code === "SQLITE_CONSTRAINT") {
    return res.status(409).json({
      error: "Database constraint violation.",
      timestamp: new Date().toISOString()
    });
  }

  const payload = {
    error: redactText(err.message || "Internal server error"),
    timestamp: new Date().toISOString()
  };

  if (err.code !== undefined) {
    payload.code = err.code;
  }

  if (err.details !== undefined) {
    payload.details = redactSensitiveData(err.details);
  }

  return res.status(err.statusCode || 500).json(payload);
};

// ── Application-Level Constraint Validation ───────────────────────────────────

/**
 * Validate that a menu item exists and is available.
 * Used to ensure data integrity before order operations.
 */
const validateMenuItemExists = async (req, res, next) => {
  const db = require("../database/db");
  const menuItemId = toPositiveInteger(req.body?.menu_item_id || req.params?.menuItemId);
  
  if (!menuItemId) {
    return next(createHttpError(400, "Valid menu_item_id is required."));
  }
  
  db.get("SELECT id, is_available FROM menu_items WHERE id = ?", [menuItemId], (err, row) => {
    if (err) {
      return next(err);
    }
    if (!row) {
      return next(createHttpError(404, "Menu item not found."));
    }
    if (!row.is_available) {
      return next(createHttpError(400, "Menu item is not available for ordering."));
    }
    next();
  });
};

/**
 * Validate that a table exists.
 * Used to ensure data integrity before order operations.
 */
const validateTableExists = async (req, res, next) => {
  const db = require("../database/db");
  const tableId = toPositiveInteger(req.body?.table_id || req.params?.tableId);
  
  if (!tableId) {
    return next(createHttpError(400, "Valid table_id is required."));
  }
  
  db.get("SELECT id FROM tables WHERE id = ?", [tableId], (err, row) => {
    if (err) {
      return next(err);
    }
    if (!row) {
      return next(createHttpError(404, "Table not found."));
    }
    next();
  });
};

/**
 * Validate that a category exists.
 * Used to ensure data integrity before menu operations.
 */
const validateCategoryExists = async (req, res, next) => {
  const db = require("../database/db");
  const categoryId = toPositiveInteger(req.body?.category_id || req.params?.categoryId);
  
  if (!categoryId) {
    return next(createHttpError(400, "Valid category_id is required."));
  }
  
  db.get("SELECT id FROM categories WHERE id = ?", [categoryId], (err, row) => {
    if (err) {
      return next(err);
    }
    if (!row) {
      return next(createHttpError(404, "Category not found."));
    }
    next();
  });
};

/**
 * Validate that a modifier group exists.
 * Used to ensure data integrity before modifier operations.
 */
const validateModifierGroupExists = async (req, res, next) => {
  const db = require("../database/db");
  const groupId = toPositiveInteger(req.body?.group_id || req.params?.groupId);
  
  if (!groupId) {
    return next(createHttpError(400, "Valid group_id is required."));
  }
  
  db.get("SELECT id FROM modifier_groups WHERE id = ?", [groupId], (err, row) => {
    if (err) {
      return next(err);
    }
    if (!row) {
      return next(createHttpError(404, "Modifier group not found."));
    }
    next();
  });
};

/**
 * Validate that a modifier option exists and belongs to the specified group.
 * Used to ensure data integrity before modifier operations.
 */
const validateModifierOptionExists = async (req, res, next) => {
  const db = require("../database/db");
  const optionId = toPositiveInteger(req.body?.option_id || req.params?.optionId);
  const groupId = toPositiveInteger(req.body?.group_id || req.params?.groupId);
  
  if (!optionId) {
    return next(createHttpError(400, "Valid option_id is required."));
  }
  
  if (!groupId) {
    return next(createHttpError(400, "Valid group_id is required."));
  }
  
  db.get("SELECT id FROM modifier_options WHERE id = ? AND group_id = ?", [optionId, groupId], (err, row) => {
    if (err) {
      return next(err);
    }
    if (!row) {
      return next(createHttpError(404, "Modifier option not found or does not belong to the specified group."));
    }
    next();
  });
};

/**
 * Validate that a pattern exists.
 * Used to ensure data integrity before pattern operations.
 */
const validatePatternExists = async (req, res, next) => {
  const db = require("../database/db");
  const patternId = toPositiveInteger(req.body?.pattern_id || req.params?.patternId);
  
  if (!patternId) {
    return next(createHttpError(400, "Valid pattern_id is required."));
  }
  
  db.get("SELECT id FROM patterns WHERE id = ?", [patternId], (err, row) => {
    if (err) {
      return next(err);
    }
    if (!row) {
      return next(createHttpError(404, "Pattern not found."));
    }
    next();
  });
};

/**
 * Validate that a repository image exists.
 * Used to ensure data integrity before image operations.
 */
const validateRepoImageExists = async (req, res, next) => {
  const db = require("../database/db");
  const imageId = toPositiveInteger(req.body?.repo_image_id || req.params?.imageId);
  
  if (!imageId) {
    return next(createHttpError(400, "Valid repo_image_id is required."));
  }
  
  db.get("SELECT id FROM repo_images WHERE id = ?", [imageId], (err, row) => {
    if (err) {
      return next(err);
    }
    if (!row) {
      return next(createHttpError(404, "Repository image not found."));
    }
    next();
  });
};

module.exports = {
  ORDER_STATUSES,
  MAX_ITEM_QUANTITY,
  MAX_APPROVAL_REQUEST_QUANTITY,
  asyncHandler,
  createHttpError,
  validateOrderCreation,
  validateOrderApprovalRequest,
  validateStatusUpdate,
  validateOrderIdParam,
  validateOrderItemIdParam,
  validateOrderItemQuantity,
  validateOrderQuery,
  validateQrCodeParam,
  validatePaymentCreation,
  validateSplitPayment,
  validateVATEdit,
  validateAddItem,
  validateMenuItemExists,
  validateTableExists,
  validateCategoryExists,
  validateModifierGroupExists,
  validateModifierOptionExists,
  validatePatternExists,
  validateRepoImageExists,
  notFoundHandler,
  errorHandler
};
