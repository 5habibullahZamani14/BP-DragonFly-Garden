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
    name: "Recipe sold-out item",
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
    run: async () => ({}),
    getDefaultPatternImage: async () => null,
    invalidateDefaultPatternCache: () => {},
    clearCachePattern: () => {},
  },
};

const { getMenu } = require("./menuController");

test("full customer menu includes manual and recipe sold-out items", async () => {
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
  assert.equal(responseBody[1].is_sold_out, true);
});
