const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

let menuItemImageUrl = null;
const databaseUpdates = [];
const broadcasts = [];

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
    all: async () => [],
    get: async (sql) => {
      if (sql.includes("AS count")) return { count: 0 };
      return menuItemImageUrl ? { image_url: menuItemImageUrl } : null;
    },
    run: async (sql, params) => {
      databaseUpdates.push({ sql, params });
      return {};
    },
    getDefaultPatternImage: async () => null,
    invalidateDefaultPatternCache: () => {},
    clearCachePattern: () => {},
  },
};

const imageCompressorModule = require.resolve("../utils/imageCompressor");
require.cache[imageCompressorModule] = {
  id: imageCompressorModule,
  filename: imageCompressorModule,
  loaded: true,
  exports: { compressImage: async () => {} },
};

const menuController = require("./menuController");
menuController.setBroadcast((event) => broadcasts.push(event));

const menuImagesDirectory = path.resolve(__dirname, "../../../../frontend/public/menu-images");
const response = () => ({
  statusCode: 200,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});

test("uploads an item photo without requiring an image-repository section and replaces the old link", async () => {
  const oldFilename = `fb-${"a".repeat(64)}.webp`;
  const newFilename = `menu-${"b".repeat(64)}.webp`;
  const oldImagePath = path.join(menuImagesDirectory, oldFilename);
  const newImagePath = path.join(menuImagesDirectory, newFilename);
  fs.mkdirSync(menuImagesDirectory, { recursive: true });
  fs.writeFileSync(oldImagePath, "old image");
  fs.writeFileSync(newImagePath, "new image");
  menuItemImageUrl = `/menu-images/${oldFilename}`;
  databaseUpdates.length = 0;
  broadcasts.length = 0;

  try {
    const res = response();
    await menuController.uploadMenuItemImage(
      { params: { id: "17" }, file: { filename: newFilename } },
      res,
    );

    assert.deepEqual(res.body, {
      success: true,
      image_url: `/menu-images/${newFilename}`,
      repo_image_id: null,
    });
    assert.deepEqual(databaseUpdates[0], {
      sql: "UPDATE menu_items SET image_url = ?, repo_image_id = NULL WHERE id = ?",
      params: [`/menu-images/${newFilename}`, 17],
    });
    assert.equal(fs.existsSync(oldImagePath), false);
    assert.equal(fs.existsSync(newImagePath), true);
    assert.deepEqual(broadcasts, [{ type: "MENU_UPDATE", payload: { id: 17 } }]);
  } finally {
    fs.rmSync(oldImagePath, { force: true });
    fs.rmSync(newImagePath, { force: true });
  }
});

test("clears an item's photo and removes its unused managed file", async () => {
  const filename = `menu-${"c".repeat(64)}.webp`;
  const imagePath = path.join(menuImagesDirectory, filename);
  fs.mkdirSync(menuImagesDirectory, { recursive: true });
  fs.writeFileSync(imagePath, "menu image");
  menuItemImageUrl = `/menu-images/${filename}`;
  databaseUpdates.length = 0;
  broadcasts.length = 0;

  try {
    const res = response();
    await menuController.clearMenuItemImage({ params: { id: "23" } }, res);

    assert.deepEqual(res.body, { success: true });
    assert.deepEqual(databaseUpdates[0], {
      sql: "UPDATE menu_items SET image_url = NULL, repo_image_id = NULL WHERE id = ?",
      params: [23],
    });
    assert.equal(fs.existsSync(imagePath), false);
    assert.deepEqual(broadcasts, [{ type: "MENU_UPDATE", payload: { id: 23 } }]);
  } finally {
    fs.rmSync(imagePath, { force: true });
  }
});

test("updating an item with a selected repository image clears its direct photo", async () => {
  const filename = `menu-${"d".repeat(64)}.webp`;
  const imagePath = path.join(menuImagesDirectory, filename);
  fs.mkdirSync(menuImagesDirectory, { recursive: true });
  fs.writeFileSync(imagePath, "old menu image");
  menuItemImageUrl = `/menu-images/${filename}`;
  databaseUpdates.length = 0;

  try {
    const res = response();
    await menuController.updateMenuItem(
      { params: { id: "29" }, body: { image_url: null, repo_image_id: 5 } },
      res,
    );

    assert.match(databaseUpdates[0].sql, /image_url = CASE WHEN \? = 1 THEN \? ELSE image_url END/);
    assert.equal(databaseUpdates[0].params[4], 1);
    assert.equal(databaseUpdates[0].params[5], null);
    assert.equal(databaseUpdates[0].params[7], 1);
    assert.equal(databaseUpdates[0].params[8], 5);
    assert.equal(fs.existsSync(imagePath), false);
    assert.deepEqual(res.body, { success: true });
  } finally {
    fs.rmSync(imagePath, { force: true });
  }
});
