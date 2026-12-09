const assert = require("node:assert/strict");
const test = require("node:test");

const dbCalls = { gets: [], alls: [], runs: [] };
let storedPrinterPreferences = {};
let storedReceiptStatus = "printed";
const reportFixtures = { liveOrders: [], archivedOrders: [], paymentMethods: [], payments: [] };
const databaseModule = require.resolve("../database/db");
require.cache[databaseModule] = {
  id: databaseModule,
  filename: databaseModule,
  loaded: true,
  exports: {
    get(sql, params, callback) {
    if (typeof params === "function") {
      callback = params;
      params = [];
    }
      dbCalls.gets.push({ sql, params });
      if (sql.includes("SELECT status FROM daily_sales_receipt_logs")) {
        callback(null, storedReceiptStatus ? { status: storedReceiptStatus } : null);
      } else if (sql.includes("printer_preferences")) {
        callback(null, { value: JSON.stringify(storedPrinterPreferences) });
      } else {
        callback(null, null);
      }
    },
    all(sql, params, callback) {
      dbCalls.alls.push({ sql, params });
      if (sql.includes("FROM orders")) {
        callback(null, reportFixtures.liveOrders);
      } else if (sql.includes("FROM archived_orders")) {
        callback(null, reportFixtures.archivedOrders);
      } else if (sql.includes("FROM payments")) {
        callback(null, reportFixtures.payments);
      } else if (sql.includes("FROM payment_methods")) {
        callback(null, reportFixtures.paymentMethods);
      } else {
        callback(null, []);
      }
    },
    run(sql, params, callback) {
      dbCalls.runs.push({ sql, params });
      if (sql.includes("INSERT INTO daily_sales_receipt_logs")) {
        storedReceiptStatus = params[1];
      }
      callback.call({ changes: 1, lastID: 1 }, null);
    },
  },
};

const printerCalls = [];
const printerServiceModule = require.resolve("./printerService");
require.cache[printerServiceModule] = {
  id: printerServiceModule,
  filename: printerServiceModule,
  loaded: true,
  exports: {
    getReceiptCopyCounts: async () => ({ daily_sales_report: 1 }),
    getGroupedSalesSummary: (orders) => ({
      orderCount: orders.length,
      totalSales: orders.reduce((sum, order) => sum + order.payments.reduce(
        (paymentSum, payment) => paymentSum + payment.amount_paid,
        0,
      ), 0),
    }),
    printDailySalesReport: async (...args) => {
      printerCalls.push(args);
      return { success: true };
    },
  },
};

const dailySalesReceiptService = require("./dailySalesReceiptService");

test.beforeEach(() => {
  dbCalls.gets.length = 0;
  dbCalls.alls.length = 0;
  dbCalls.runs.length = 0;
  printerCalls.length = 0;
  storedPrinterPreferences = {};
  storedReceiptStatus = "printed";
  reportFixtures.liveOrders = [];
  reportFixtures.archivedOrders = [];
  reportFixtures.paymentMethods = [];
  reportFixtures.payments = [];
});

test("does not print an already printed report unless reprinting is explicitly requested", async () => {
  const result = await dailySalesReceiptService.printDailySalesReportForDate("2026-11-26");

  assert.equal(result.success, false);
  assert.equal(result.alreadyPrinted, true);
  assert.equal(printerCalls.length, 0);
});

test("allows a manager-requested reprint of an already printed report", async () => {
  const result = await dailySalesReceiptService.printDailySalesReportForDate(
    "2026-11-26",
    { allowReprint: true },
  );

  assert.equal(result.success, true);
  assert.equal(result.salesDate, "2026-11-26");
  assert.equal(printerCalls.length, 1);
  assert.equal(dbCalls.runs.length, 3);
  assert.match(dbCalls.runs[1].sql, /INSERT INTO daily_sales_receipt_logs/);
});

test("manual and scheduled printing use the saved payment-grouping preference", async () => {
  storedPrinterPreferences = { daily_sales_group_by_payment_method: true };

  await dailySalesReceiptService.printDailySalesReportForDate(
    "2026-11-26",
    { allowReprint: true },
  );

  assert.deepEqual(printerCalls[0][2], { groupByPaymentMethod: true });
  assert.equal(dbCalls.runs[1].params[8], 0);
});

test("status transitions are written to the Grand Archive with the report date", async () => {
  storedReceiptStatus = "missed";
  await dailySalesReceiptService.printDailySalesReportForDate("2026-11-26", {
    allowReprint: true,
    actorId: "manager-1",
    actorName: "Manager",
  });

  const audit = dbCalls.runs.find((call) => call.sql.includes("INSERT INTO grand_archive_logs"));
  assert.ok(audit);
  assert.equal(audit.params[0], "DAILY_SALES_REPORT_PRINTED");
  assert.equal(audit.params[1], "manager-1");
  assert.equal(audit.params[3], "2026-11-26");
  assert.equal(storedReceiptStatus, "printed");
});

test("daily sales data retains live and archived payment methods for grouping", async () => {
  reportFixtures.liveOrders = [{
    id: 8,
    daily_ticket_number: 8,
    total_price: 10,
    payment_status: "paid",
    vat_rate: 0,
    service_charge_rate: 0,
  }];
  reportFixtures.payments = [{
    order_id: 8,
    payment_method_id: 1,
    payment_method: "Cash",
    amount_paid: 10,
    payment_date: "2026-11-26 12:00:00",
  }];
  reportFixtures.archivedOrders = [{
    original_order_id: 9,
    daily_ticket_number: 9,
    total_price: 20,
    payment_status: "paid",
    vat_rate: 0,
    service_charge_rate: 0,
    order_data: JSON.stringify({
      id: 9,
      daily_ticket_number: 9,
      total_price: 20,
      payment_status: "paid",
      payments: [{ payment_method: "E-Wallet", amount_paid: 20 }],
    }),
  }];
  reportFixtures.paymentMethods = [
    { id: 1, name: "Cash" },
    { id: 2, name: "E-Wallet" },
  ];

  const orders = await dailySalesReceiptService.getOrdersForDate("2026-11-26");

  assert.deepEqual(orders.map((order) => order.payments[0].payment_method_id), [1, 2]);
  assert.deepEqual(orders.map((order) => order.payments[0].amount_paid), [10, 20]);
});

test("paid archived orders without legacy payment details remain visible as unclassified sales", async () => {
  reportFixtures.archivedOrders = [{
    original_order_id: 12,
    daily_ticket_number: 12,
    total_price: 10.02,
    payment_status: null,
    vat_rate: 0.06,
    service_charge_rate: 0.1,
    order_data: JSON.stringify({
      id: 12,
      daily_ticket_number: 12,
      total_price: 10.02,
      payment_status: "paid",
      vat_rate: 0.06,
      service_charge_rate: 0.1,
      payments: [],
    }),
  }];

  const [order] = await dailySalesReceiptService.getOrdersForDate("2026-11-26");

  assert.equal(order.payments[0].payment_method, "Payment method unavailable");
  assert.equal(order.payments[0].amount_paid, 11.7);
});
