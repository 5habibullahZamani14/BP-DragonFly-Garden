const assert = require("node:assert/strict");
const test = require("node:test");

const menuRows = [
  {
    id: 1,
    name: "Manually sold-out item",
    is_available: 0,
    is_sold_out: 0,
    is_popular: 0,
    is_promo: 0,
    promo_affects_price: 0,
    is_dynamic_price: 0,
    category_id: 1,
    category_name: "Mains",
  },
  {
    id: 2,
    name: "Low-stock item",
    is_available: 1,
    is_sold_out: 1,
    is_popular: 0,
    is_promo: 0,
    promo_affects_price: 0,
    is_dynamic_price: 0,
    category_id: 1,
    category_name: "Mains",
  },
];
const menuQueries = [];
const availabilityLookups = [];
const availabilityUpdates = [];

const databaseModule = require.resolve("../database/db");
require.cache[databaseModule] = {
  id: databaseModule,
  filename: databaseModule,
  loaded: true,
  exports: {},
};

const dbUtilsModule = require.resolve("../utils/dbUtils");
require.cache[dbUtilsModule] = {
  id: dbUtilsModule,
  filename: dbUtilsModule,
  loaded: true,
  exports: {
    all: async (sql) => {
      menuQueries.push(sql);
      return sql.includes("FROM menu_items") ? menuRows : [];
    },
    get: async (sql, params) => {
      availabilityLookups.push({ sql, params });
      return params[0] === 2 ? { id: 2 } : null;
    },
    run: async (sql, params) => {
      availabilityUpdates.push({ sql, params });
      return {};
    },
    getDefaultPatternImage: async () => null,
    invalidateDefaultPatternCache: () => {},
    clearCachePattern: () => {},
  },
};

const { getMenu, setMenuItemAvailability } = require("./menuController");

test("full customer menu marks items sold out only when manually unavailable", async () => {
  let responseBody;
  await getMenu(
    { query: { all: "true" } },
    { json: (body) => { responseBody = body; } },
  );

  assert.doesNotMatch(menuQueries[0], /WHERE menu_items\.is_available = 1/);
  assert.equal(responseBody.length, 2);
  assert.equal(responseBody[0].is_available, false);
  assert.equal(responseBody[0].is_sold_out, true);
  assert.equal(responseBody[1].is_available, true);
  assert.equal(responseBody[1].is_sold_out, false);
  assert.doesNotMatch(menuQueries[0], /inventory_items|menu_item_ingredients/);
});

test("manual availability changes update only the menu item's availability flag", async () => {
  const result = await setMenuItemAvailability("2", false);

  assert.deepEqual(result, { id: 2, is_available: false });
  assert.deepEqual(availabilityLookups.at(-1), {
    sql: "SELECT id FROM menu_items WHERE id = ?",
    params: [2],
  });
  assert.deepEqual(availabilityUpdates.at(-1), {
    sql: "UPDATE menu_items SET is_available = ? WHERE id = ?",
    params: [0, 2],
  });
  await assert.rejects(setMenuItemAvailability("999", true), { statusCode: 404 });
  await assert.rejects(setMenuItemAvailability("not-an-id", true), { statusCode: 400 });
});
