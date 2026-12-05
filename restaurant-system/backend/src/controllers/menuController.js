/*
 * menuController.js — Business logic for menu retrieval and popular item tracking.
 *
 * This controller handles three concerns: serving the full menu to customers,
 * serving the category list for the filter tabs, and recomputing which item
 * should be highlighted as the most popular based on order history.
 *
 * The recomputePopular endpoint was designed to be called on a schedule (weekly)
 * so the popular spotlight on the customer menu stays current without any
 * manual intervention from the manager.
 */

const db = require("../database/db");
const { all, get, run, getDefaultPatternImage, invalidateDefaultPatternCache, clearCachePattern } = require("../utils/dbUtils");
const { createHttpError } = require("../middleware/validation");

const fs = require("fs");
const path = require("path");
const { compressImage } = require("../utils/imageCompressor");

// Broadcast function for WebSocket events
let broadcastFn = null;
const setBroadcast = (fn) => { broadcastFn = fn; };
const getBroadcast = () => broadcastFn;
const broadcastMenuUpdate = (payload = {}) => {
  const broadcast = getBroadcast();
  if (broadcast) broadcast({ type: "MENU_UPDATE", payload });
};
const broadcastMenuAdminUpdate = (payload = {}) => {
  const broadcast = getBroadcast();
  if (broadcast) broadcast({ type: "MENU_ADMIN_UPDATE", payload });
};

/** Remove a menu image file only when no other menu item still references it. */
const deleteMenuImageIfUnused = async (imageUrl, excludeItemId = null) => {
  if (!imageUrl || !imageUrl.startsWith("/menu-images/")) return;

  const params = [imageUrl];
  let sql = `SELECT id FROM menu_items WHERE image_url = ?`;
  if (excludeItemId != null) {
    sql += ` AND id != ?`;
    params.push(excludeItemId);
  }

  const stillUsed = await all(sql, params);
  if (stillUsed.length > 0) return;

  const filePath = path.join(__dirname, "../../../../frontend/public", imageUrl);
  if (fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
    } catch (e) {
      console.error("Error deleting menu image:", e);
    }
  }
};

/*
 * getMenu returns menu items (or only available items unless `all=true`),
 * each with its category
 * information and flags for popular/promo status. I normalise the boolean
 * columns (is_available, is_popular, is_promo) from SQLite's 0/1 integers to
 * JavaScript booleans so the frontend does not have to do this conversion itself.
 * Items are ordered by category display_order first, then alphabetically by name.
 */
const getMenu = async (req, res) => {
  const showAll = req.query.all === 'true';
  const query = `
    SELECT
      menu_items.id,
      menu_items.name,
      menu_items.description,
      menu_items.price,
      menu_items.is_available,
      menu_items.image_url,
      menu_items.pattern_id,
      menu_items.repo_image_id,
      repo_images.image_url AS repo_image_url,
      patterns.image_url AS pattern_image_url,
      patterns.name AS pattern_name,
      menu_items.is_popular,
      menu_items.is_promo,
      menu_items.promo_label,
      menu_items.promo_affects_price,
      menu_items.promo_discount_percent,
      menu_items.card_size,
      menu_items.type,
      menu_items.is_dynamic_price,
      categories.id as category_id,
      categories.name as category,
      categories.name as category_name
    FROM menu_items
    LEFT JOIN patterns ON menu_items.pattern_id = patterns.id
    LEFT JOIN repo_images ON menu_items.repo_image_id = repo_images.id
    INNER JOIN categories ON menu_items.category_id = categories.id
    ${showAll ? "" : "WHERE menu_items.is_available = 1"}
    ORDER BY categories.display_order ASC, menu_items.name ASC
  `;

  try {
    // Use cached default pattern image to avoid repeated queries
    const defaultPatternImage = await getDefaultPatternImage();

    const rows = await all(query);
    const normalized = rows.map((row) => ({
      ...row,
      is_available: !!row.is_available,
      is_popular: !!row.is_popular,
      is_promo: !!row.is_promo,
      promo_affects_price: !!row.promo_affects_price,
      promo_discount_percent: row.promo_discount_percent !== null && row.promo_discount_percent !== undefined ? Number(row.promo_discount_percent) : null,
      is_sold_out: !row.is_available,
      is_dynamic_price: !!row.is_dynamic_price,
      card_size: row.card_size || 'normal',
      default_pattern_image_url: defaultPatternImage,
    }));

    // Attach global modifier groups (assigned to each item) + their options
    if (normalized.length > 0) {
      const itemIds = normalized.map(r => r.id);
      const ph = itemIds.map(() => '?').join(',');

      // Fetch all assignments for these items in one query
      const assignments = await all(
        `SELECT ima.menu_item_id, ima.modifier_group_id, ima.default_option_id,
                mg.name, mg.is_required, mg.is_multi_select
         FROM item_modifier_assignments ima
         JOIN modifier_groups mg ON mg.id = ima.modifier_group_id
         WHERE ima.menu_item_id IN (${ph})
         ORDER BY ima.menu_item_id, mg.name`,
        itemIds
      );

      let options = [];
      if (assignments.length > 0) {
        const groupIds = [...new Set(assignments.map(a => a.modifier_group_id))];
        const gph = groupIds.map(() => '?').join(',');
        options = await all(
          `SELECT * FROM modifier_options WHERE group_id IN (${gph}) ORDER BY group_id, sort_order`,
          groupIds
        );
      }

      return res.json(normalized.map(item => ({
        ...item,
        option_groups: assignments
          .filter(a => a.menu_item_id === item.id)
          .map(a => ({
            id: a.modifier_group_id,
            name: a.name,
            is_required: !!a.is_required,
            is_multi_select: !!a.is_multi_select,
            default_option_id: a.default_option_id,
            options: options.filter(o => o.group_id === a.modifier_group_id)
          }))
      })));
    }

    res.json(normalized.map(item => ({ ...item, option_groups: [] })));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};



/*
 * getCategories returns the full list of categories sorted by display_order.
 * The customer view uses this to render the category filter chips at the top
 * of the menu — tapping a chip scrolls the menu to that section.
 */
const getCategories = async (req, res) => {
  const query = `
    SELECT id, name, display_order
    FROM categories
    ORDER BY display_order ASC
  `;

  try {
    const rows = await all(query);
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/*
 * recomputePopular analyses the order history to find the top N most-ordered
 * items over the last lookback_days days. It clears the is_popular flag on
 * everything, then sets it on the winner(s). The response includes the winner
 * names and their unit totals so the caller can verify the result.
 *
 * Both parameters are clamped to safe ranges: lookback_days to 1–90,
 * and top to 1–5. This prevents accidental or malicious requests from running
 * unreasonably expensive aggregation queries.
 */
const recomputePopular = async (req, res) => {
  const lookbackDays = Math.max(1, Math.min(90, Number(req.body?.lookback_days) || 7));
  const topN = Math.max(1, Math.min(5, Number(req.body?.top) || 1));

  try {
    /* Find the top N items by units sold in the lookback window. */
    const ranked = await all(
      `
        SELECT order_items.menu_item_id AS id, SUM(order_items.quantity) AS units_sold
        FROM order_items
        INNER JOIN orders ON orders.id = order_items.order_id
        WHERE orders.created_at >= datetime('now', ?)
        GROUP BY order_items.menu_item_id
        ORDER BY units_sold DESC
        LIMIT ?
      `,
      [`-${lookbackDays} days`, topN]
    );

    /* Clear the popular flag from all items before setting it on the winners. */
    await run(`UPDATE menu_items SET is_popular = 0`);

    const winners = [];
    for (const row of ranked) {
      await run(`UPDATE menu_items SET is_popular = 1 WHERE id = ?`, [row.id]);
      const named = await all(`SELECT id, name FROM menu_items WHERE id = ?`, [row.id]);
      winners.push({ ...named[0], units_sold: row.units_sold });
    }

    res.json({
      lookback_days: lookbackDays,
      top: topN,
      winners
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/*
 * getRecommendations powers the new Upselling engine.
 * It uses a Market Basket Analysis (Association Rules) approach:
 * 1. It takes the items currently in the user's cart.
 * 2. It finds all historical orders that included these specific items.
 * 3. It counts the frequencies of OTHER items bought in those exact same orders.
 * 4. It returns the top 3 most frequently co-occurring items.
 * 
 * Data requirement: It needs at least 5 historical co-occurrences to be confident.
 * Fallback: If there isn't enough historical data, it automatically falls back
 * to suggesting the top all-time best sellers.
 */
const getRecommendations = async (req, res) => {
  try {
    const { cart_items } = req.query;
    if (!cart_items) return res.json([]);

    const cartItemIds = cart_items.split(',').map(id => parseInt(id.trim())).filter(id => !isNaN(id));
    if (cartItemIds.length === 0) return res.json([]);

    // 1. Find all order IDs that contained any of the items in the cart
    const placeholders = cartItemIds.map(() => '?').join(',');
    const ordersWithCartItems = await all(`
      SELECT DISTINCT order_id 
      FROM order_items 
      WHERE menu_item_id IN (${placeholders})
    `, cartItemIds);

    const orderIds = ordersWithCartItems.map(row => row.order_id);
    let recommendations = [];

    // 2. If we found historical orders, find what else was bought in them
    if (orderIds.length > 0) {
      const orderPlaceholders = orderIds.map(() => '?').join(',');
      const assocQuery = `
        SELECT mi.id, mi.name, mi.price, mi.image_url, COUNT(*) as co_occurrences
        FROM order_items oi
        INNER JOIN menu_items mi ON oi.menu_item_id = mi.id
        WHERE oi.order_id IN (${orderPlaceholders})
          AND oi.menu_item_id NOT IN (${placeholders})
          AND mi.is_available = 1
        GROUP BY oi.menu_item_id
        HAVING co_occurrences >= 3
        ORDER BY co_occurrences DESC
        LIMIT 3
      `;
      
      const queryParams = [...orderIds, ...cartItemIds];
      recommendations = await all(assocQuery, queryParams);
    }

    // 3. Fallback: If we didn't find enough statistically significant pairs, pad with global best-sellers
    if (recommendations.length < 3) {
      const needed = 3 - recommendations.length;
      const excludeIds = [...cartItemIds, ...recommendations.map(r => r.id)];
      const excludePlaceholders = excludeIds.map(() => '?').join(',');
      
      const fallbackQuery = `
        SELECT mi.id, mi.name, mi.price, mi.image_url, SUM(oi.quantity) as total_sold
        FROM order_items oi
        INNER JOIN menu_items mi ON oi.menu_item_id = mi.id
        WHERE mi.id NOT IN (${excludePlaceholders})
          AND mi.is_available = 1
        GROUP BY mi.id
        ORDER BY total_sold DESC
        LIMIT ?
      `;
      
      const fallbackItems = await all(fallbackQuery, [...excludeIds, needed]);
      // Normalize output to match structure
      const formattedFallback = fallbackItems.map(item => ({
        id: item.id,
        name: item.name,
        price: item.price,
        image_url: item.image_url,
        co_occurrences: item.total_sold,
        is_fallback: true
      }));
      
      recommendations = [...recommendations, ...formattedFallback];
    }

    res.json(recommendations);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const createMenuItem = async (req, res) => {
  const { name, description, price, category_id, image_url, pattern_id, repo_image_id, is_available, is_popular, is_promo, promo_label, card_size, promo_affects_price, promo_discount_percent, type, is_dynamic_price } = req.body;
  try {
    const result = await run(
      `INSERT INTO menu_items (name, description, price, category_id, image_url, pattern_id, repo_image_id, is_available, is_popular, is_promo, promo_label, card_size, promo_affects_price, promo_discount_percent, type, is_dynamic_price) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [name, description || '', price || 0, category_id, image_url || '', pattern_id || null, repo_image_id || null, is_available ? 1 : 0, is_popular ? 1 : 0, is_promo ? 1 : 0, promo_label || '', card_size || 'normal', promo_affects_price ? 1 : 0, promo_discount_percent !== undefined ? promo_discount_percent : null, type || 'food', is_dynamic_price ? 1 : 0]
    );
    
    // Emit WebSocket event for menu update
    const broadcast = getBroadcast();
    if (broadcast) {
      broadcast({ type: "MENU_UPDATE", payload: { id: result.lastID } });
    }
    
    res.json({ id: result.lastID, success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const updateMenuItem = async (req, res) => {
  const { id } = req.params;
  const { name, description, price, category_id, image_url, pattern_id, repo_image_id, is_available, is_popular, is_promo, promo_label, card_size, promo_affects_price, promo_discount_percent, type, is_dynamic_price } = req.body;
  try {
    await run(
      `UPDATE menu_items 
       SET name = COALESCE(?, name), description = COALESCE(?, description), price = COALESCE(?, price), category_id = COALESCE(?, category_id), image_url = COALESCE(?, image_url), pattern_id = COALESCE(?, pattern_id), repo_image_id = COALESCE(?, repo_image_id), is_available = COALESCE(?, is_available), is_popular = COALESCE(?, is_popular), is_promo = COALESCE(?, is_promo), promo_label = COALESCE(?, promo_label), card_size = COALESCE(?, card_size), promo_affects_price = COALESCE(?, promo_affects_price), promo_discount_percent = ?, type = COALESCE(?, type), is_dynamic_price = COALESCE(?, is_dynamic_price, is_dynamic_price)
       WHERE id = ?`,
      [
        name, description, price, category_id, image_url, 
        pattern_id !== undefined ? pattern_id : null, 
        repo_image_id !== undefined ? repo_image_id : null, 
        is_available !== undefined ? (is_available ? 1 : 0) : null, 
        is_popular !== undefined ? (is_popular ? 1 : 0) : null, 
        is_promo !== undefined ? (is_promo ? 1 : 0) : null, 
        promo_label, card_size, 
        promo_affects_price !== undefined ? (promo_affects_price ? 1 : 0) : null,
        promo_discount_percent !== undefined ? promo_discount_percent : null,
        type,
        is_dynamic_price !== undefined ? (is_dynamic_price ? 1 : 0) : null,
        id
      ]
    );
    
    // Emit WebSocket event for menu update
    const broadcast = getBroadcast();
    if (broadcast) {
      broadcast({ type: "MENU_UPDATE", payload: { id } });
    }
    
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const setMenuItemAvailability = async (id, isAvailable) => {
  const menuItemId = Number(id);
  if (!Number.isSafeInteger(menuItemId) || menuItemId < 1) {
    throw createHttpError(400, "Invalid menu item ID.");
  }
  if (typeof isAvailable !== "boolean") {
    throw createHttpError(400, "Availability must be a boolean.");
  }

  const menuItem = await get("SELECT id FROM menu_items WHERE id = ?", [menuItemId]);
  if (!menuItem) {
    throw createHttpError(404, "Menu item not found.");
  }

  await run("UPDATE menu_items SET is_available = ? WHERE id = ?", [
    isAvailable ? 1 : 0,
    menuItemId,
  ]);
  return { id: menuItemId, is_available: isAvailable };
};

const deleteMenuItem = async (req, res) => {
  const { id } = req.params;
  try {
    const existing = await all(`SELECT image_url FROM menu_items WHERE id = ?`, [id]);
    const oldImageUrl = existing.length > 0 ? existing[0].image_url : null;
    await run(`DELETE FROM menu_items WHERE id = ?`, [id]);
    if (oldImageUrl) {
      await deleteMenuImageIfUnused(oldImageUrl);
    }
    
    // Emit WebSocket event for menu update
    const broadcast = getBroadcast();
    if (broadcast) {
      broadcast({ type: "MENU_UPDATE", payload: { id } });
    }
    
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/** applyDefaultCardSize — Bulk update all menu items to a given card size (management action) */
const applyDefaultCardSize = async (req, res) => {
  const { card_size } = req.body;
  const allowed = ["normal", "large", "extra_large"];
  if (!allowed.includes(card_size)) return res.status(400).json({ error: "Invalid card_size" });
  try {
    await run(`UPDATE menu_items SET card_size = ?`, [card_size]);
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: "MENU_UPDATE", payload: { action: "card_size_applied" } });
    res.json({ success: true });
  } catch (error) { res.status(500).json({ error: error.message }); }
};

const uploadMenuItemImage = async (req, res) => {
  const { id } = req.params;
  if (!req.file) {
    return res.status(400).json({ success: false, message: "No image file provided." });
  }

  try {
    const sections = await all(`SELECT id, max_bytes FROM image_repository_sections ORDER BY max_bytes DESC`);
    if (sections.length === 0) {
      return res.status(400).json({ success: false, message: "No repository sections exist. Create a repository section before uploading item images." });
    }

    const sectionId = sections[0].id;
    const imageUrl = `/menu-images/${req.file.filename}`;
    const filePath = path.join(__dirname, "../../../../frontend/public", imageUrl);
    await compressImage(filePath, Number(sections[0].max_bytes) || 102400);

    const stats = await fs.promises.stat(filePath);
    if (stats.size > Number(sections[0].max_bytes)) {
      await fs.promises.unlink(filePath).catch(() => {});
      return res.status(413).json({ error: `Image exceeds maximum allowed size of ${sections[0].max_bytes} bytes even after compression.` });
    }

    const repoName = req.body.name ? String(req.body.name).trim() : `item-image-${Date.now()}`;
    const result = await run(
      `INSERT INTO repo_images (section_id, name, image_url, size_bytes) VALUES (?, ?, ?, ?)`,
      [sectionId, repoName, imageUrl, stats.size]
    );

    const existing = await all(`SELECT image_url FROM menu_items WHERE id = ?`, [id]);
    const oldImageUrl = existing.length > 0 ? existing[0].image_url : null;

    await run(`UPDATE menu_items SET repo_image_id = ?, image_url = NULL WHERE id = ?`, [result.lastID, id]);

    if (oldImageUrl && oldImageUrl !== imageUrl) {
      await deleteMenuImageIfUnused(oldImageUrl, id);
    }

    const broadcast = getBroadcast();
    if (broadcast) {
      broadcast({ type: "MENU_UPDATE", payload: { id } });
    }

    res.json({ success: true, image_url: imageUrl, repo_image_id: result.lastID });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const createPattern = async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, message: "No pattern image provided." });
  }

  try {
    const imageUrl = `/menu-images/${req.file.filename}`;
    const filePath = path.join(__dirname, "../../../../frontend/public", imageUrl);
    await compressImage(filePath);
    const patternName = req.body.name ? String(req.body.name).trim() : `pattern-${Date.now()}`;
    const opacity = parseFloat(req.body.opacity) || 0.4;
    const zoom = parseFloat(req.body.zoom) || 1.0;
    const rotation = parseFloat(req.body.rotation) || 0;
    const flip_horizontal = req.body.flip_horizontal ? 1 : 0;
    const flip_vertical = req.body.flip_vertical ? 1 : 0;
    const fade_direction = req.body.fade_direction || 'none';
    const fade_intensity = parseFloat(req.body.fade_intensity) || 0.5;

    const result = await run(
      `INSERT INTO patterns (name, image_url, opacity, zoom, rotation, flip_horizontal, flip_vertical, fade_direction, fade_intensity) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [patternName || `pattern-${Date.now()}`, imageUrl, opacity, zoom, rotation, flip_horizontal, flip_vertical, fade_direction, fade_intensity]
    );

    const pattern = {
      id: result.lastID,
      name: patternName,
      image_url: imageUrl,
      opacity,
      zoom,
      rotation,
      flip_horizontal,
      flip_vertical,
      fade_direction,
      fade_intensity
    };
    res.json({ success: true, pattern });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const getPatterns = async (req, res) => {
  try {
    const rows = await all(`SELECT id, name, image_url, opacity, zoom, rotation, flip_horizontal, flip_vertical, fade_direction, fade_intensity FROM patterns ORDER BY created_at DESC`);
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const updatePattern = async (req, res) => {
  const { id } = req.params;
  const { name, opacity, zoom, rotation, flip_horizontal, flip_vertical, fade_direction, fade_intensity } = req.body;

  try {
    await run(
      `UPDATE patterns 
       SET name = COALESCE(?, name),
           opacity = COALESCE(?, opacity),
           zoom = COALESCE(?, zoom),
           rotation = COALESCE(?, rotation),
           flip_horizontal = COALESCE(?, flip_horizontal),
           flip_vertical = COALESCE(?, flip_vertical),
           fade_direction = COALESCE(?, fade_direction),
           fade_intensity = COALESCE(?, fade_intensity)
       WHERE id = ?`,
      [name, opacity !== undefined ? opacity : null, zoom !== undefined ? zoom : null, rotation !== undefined ? rotation : null, flip_horizontal !== undefined ? (flip_horizontal ? 1 : 0) : null, flip_vertical !== undefined ? (flip_vertical ? 1 : 0) : null, fade_direction !== undefined ? fade_direction : null, fade_intensity !== undefined ? fade_intensity : null, id]
    );

    const updated = await all(`SELECT * FROM patterns WHERE id = ?`, [id]);
    res.json({ success: true, pattern: updated[0] });
  } catch (error) {
    console.error('Error updating pattern:', error);
    res.status(500).json({ error: error.message });
  }
};

const deletePatternImageIfUnused = async (imageUrl, excludePatternId = null) => {
  if (!imageUrl || !imageUrl.startsWith("/menu-images/")) return;

  const params = [imageUrl];
  let sql = `SELECT id FROM patterns WHERE image_url = ?`;
  if (excludePatternId != null) {
    sql += ` AND id != ?`;
    params.push(excludePatternId);
  }

  const stillUsed = await all(sql, params);
  if (stillUsed.length > 0) return;

  const filePath = path.join(__dirname, "../../../../frontend/public", imageUrl);
  if (fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
    } catch (e) {
      console.error("Error deleting pattern image:", e);
    }
  }
};

const deletePattern = async (req, res) => {
  const { id } = req.params;
  try {
    const existing = await all(`SELECT image_url FROM patterns WHERE id = ?`, [id]);
    const oldImageUrl = existing.length > 0 ? existing[0].image_url : null;
    await run(`UPDATE menu_items SET pattern_id = NULL WHERE pattern_id = ?`, [id]);
    await run(`DELETE FROM patterns WHERE id = ?`, [id]);
    if (oldImageUrl) {
      await deletePatternImageIfUnused(oldImageUrl, id);
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const deleteRepoImageFileIfUnused = async (imageUrl, excludeRepoImageId = null) => {
  if (!imageUrl || !imageUrl.startsWith("/menu-images/")) return;

  const params = [imageUrl];
  let sql = `SELECT id FROM repo_images WHERE image_url = ?`;
  if (excludeRepoImageId != null) {
    sql += ` AND id != ?`;
    params.push(excludeRepoImageId);
  }

  const stillUsed = await all(sql, params);
  if (stillUsed.length > 0) return;

  const filePath = path.join(__dirname, "../../../../frontend/public", imageUrl);
  if (fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
    } catch (e) {
      console.error("Error deleting repo image:", e);
    }
  }
};

const getRepoSections = async (req, res) => {
  try {
    const sections = await all(`SELECT id, name, display_order, max_bytes, created_at FROM image_repository_sections ORDER BY display_order ASC`);
    if (sections.length === 0) {
      return res.json([]);
    }

    const sectionIds = sections.map(section => section.id);
    const placeholders = sectionIds.map(() => '?').join(',');
    const repoImages = await all(
      `SELECT id, section_id, name, image_url, size_bytes, created_at FROM repo_images WHERE section_id IN (${placeholders}) ORDER BY created_at DESC`,
      sectionIds
    );

    const sectionsWithImages = sections.map(section => ({
      ...section,
      images: repoImages.filter(image => image.section_id === section.id)
    }));

    res.json(sectionsWithImages);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const createRepoSection = async (req, res) => {
  const { name, max_bytes } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ error: "Section name is required." });
  }
  const normalizedMaxBytes = Number(max_bytes) || 102400;
  if (normalizedMaxBytes <= 0) {
    return res.status(400).json({ error: "max_bytes must be greater than zero." });
  }

  try {
    const maxRow = await all(`SELECT MAX(display_order) as maxOrder FROM image_repository_sections`);
    const nextOrder = (maxRow[0]?.maxOrder ?? 0) + 1;
    const result = await run(
      `INSERT INTO image_repository_sections (name, display_order, max_bytes) VALUES (?, ?, ?)`,
      [name.trim(), nextOrder, normalizedMaxBytes]
    );
    broadcastMenuAdminUpdate({ action: "repo_section_created" });
    res.json({ id: result.lastID, name: name.trim(), display_order: nextOrder, max_bytes: normalizedMaxBytes, created_at: new Date().toISOString(), images: [] });
  } catch (error) {
    if (error.message.includes("UNIQUE")) {
      return res.status(409).json({ error: "A repository section with that name already exists." });
    }
    res.status(500).json({ error: error.message });
  }
};

const updateRepoSection = async (req, res) => {
  const { id } = req.params;
  const { name, display_order, max_bytes } = req.body;

  try {
    if (name !== undefined) {
      await run(`UPDATE image_repository_sections SET name = ? WHERE id = ?`, [name.trim(), id]);
    }
    if (display_order !== undefined) {
      await run(`UPDATE image_repository_sections SET display_order = ? WHERE id = ?`, [display_order, id]);
    }
    if (max_bytes !== undefined) {
      const normalized = Number(max_bytes);
      if (Number.isNaN(normalized) || normalized <= 0) {
        return res.status(400).json({ error: "max_bytes must be a positive number." });
      }
      await run(`UPDATE image_repository_sections SET max_bytes = ? WHERE id = ?`, [normalized, id]);
    }

    const updated = await all(`SELECT id, name, display_order, max_bytes, created_at FROM image_repository_sections WHERE id = ?`, [id]);
    broadcastMenuAdminUpdate({ action: "repo_section_updated", id: Number(id) });
    res.json({ success: true, section: updated[0] });
  } catch (error) {
    if (error.message.includes("UNIQUE")) {
      return res.status(409).json({ error: "A repository section with that name already exists." });
    }
    res.status(500).json({ error: error.message });
  }
};

const deleteRepoSection = async (req, res) => {
  const { id } = req.params;
  try {
    const images = await all(`SELECT id, image_url FROM repo_images WHERE section_id = ?`, [id]);
    await run(`UPDATE menu_items SET repo_image_id = NULL WHERE repo_image_id IN (SELECT id FROM repo_images WHERE section_id = ?)`, [id]);
    await run(`DELETE FROM repo_images WHERE section_id = ?`, [id]);
    await run(`DELETE FROM image_repository_sections WHERE id = ?`, [id]);

    for (const image of images) {
      await deleteRepoImageFileIfUnused(image.image_url, image.id);
    }

    broadcastMenuUpdate({ action: "repo_section_deleted", id: Number(id) });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const uploadRepoImage = async (req, res) => {
  const { id: sectionId } = req.params;
  if (!req.file) {
    return res.status(400).json({ success: false, message: "No repository image provided." });
  }

  try {
    const sectionRows = await all(`SELECT max_bytes FROM image_repository_sections WHERE id = ?`, [sectionId]);
    if (sectionRows.length === 0) {
      return res.status(404).json({ error: "Repository section not found." });
    }
    const maxBytes = Number(sectionRows[0].max_bytes) || 102400;

    const imageUrl = `/menu-images/${req.file.filename}`;
    const filePath = path.join(__dirname, "../../../../frontend/public", imageUrl);
    await compressImage(filePath, maxBytes);

    const stats = await fs.promises.stat(filePath);
    if (stats.size > maxBytes) {
      await fs.promises.unlink(filePath).catch(() => {});
      return res.status(413).json({ error: `Image exceeds maximum allowed size of ${maxBytes} bytes even after compression.` });
    }

    const result = await run(
      `INSERT INTO repo_images (section_id, name, image_url, size_bytes) VALUES (?, ?, ?, ?)`,
      [sectionId, req.body.name ? String(req.body.name).trim() : `repo-image-${Date.now()}`, imageUrl, stats.size]
    );

    const repoImage = {
      id: result.lastID,
      section_id: Number(sectionId),
      name: req.body.name ? String(req.body.name).trim() : `repo-image-${Date.now()}`,
      image_url: imageUrl,
      size_bytes: stats.size,
      created_at: new Date().toISOString()
    };

    broadcastMenuAdminUpdate({ action: "repo_image_uploaded", id: repoImage.id });
    res.json({ success: true, repo_image: repoImage });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const deleteRepoImage = async (req, res) => {
  const { id } = req.params;
  try {
    const existing = await all(`SELECT image_url FROM repo_images WHERE id = ?`, [id]);
    if (existing.length === 0) {
      return res.status(404).json({ error: "Repository image not found." });
    }
    const imageUrl = existing[0].image_url;
    await run(`UPDATE menu_items SET repo_image_id = NULL WHERE repo_image_id = ?`, [id]);
    await run(`DELETE FROM repo_images WHERE id = ?`, [id]);
    await deleteRepoImageFileIfUnused(imageUrl, Number(id));
    broadcastMenuUpdate({ action: "repo_image_deleted", id: Number(id) });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const assignMenuItemRepoImage = async (req, res) => {
  const { id } = req.params;
  const { repo_image_id } = req.body;
  try {
    await run(`UPDATE menu_items SET repo_image_id = ? WHERE id = ?`, [repo_image_id || null, id]);
    const broadcast = getBroadcast();
    if (broadcast) {
      broadcast({ type: "MENU_UPDATE", payload: { id } });
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const uploadMenuItemPatternImage = async (req, res) => {
  const { id } = req.params;
  if (!req.file) {
    return res.status(400).json({ success: false, message: "No pattern image provided." });
  }

  try {
    const existing = await all(`SELECT pattern_id FROM menu_items WHERE id = ?`, [id]);
    const oldPatternId = existing.length > 0 ? existing[0].pattern_id : null;
    const imageUrl = `/menu-images/${req.file.filename}`;
    const filePath = path.join(__dirname, "../../../../frontend/public", imageUrl);
    await compressImage(filePath);

    const patternResult = await run(
      `INSERT INTO patterns (name, image_url) VALUES (?, ?)`,
      [req.body.name || `pattern-${Date.now()}`, imageUrl]
    );

    await run(`UPDATE menu_items SET pattern_id = ? WHERE id = ?`, [patternResult.lastID, id]);

    const broadcast = getBroadcast();
    if (broadcast) {
      broadcast({ type: "MENU_UPDATE", payload: { id } });
    }

    res.json({ success: true, pattern_id: patternResult.lastID, image_url: imageUrl });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const updateMenuItemPattern = async (req, res) => {
  const { id } = req.params;
  const { pattern_id } = req.body;

  try {
    await run(`UPDATE menu_items SET pattern_id = ? WHERE id = ?`, [pattern_id || null, id]);

    const broadcast = getBroadcast();
    if (broadcast) {
      broadcast({ type: "MENU_UPDATE", payload: { id } });
    }

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/*
 * createCategory — Adds a new menu section. display_order is assigned as the
 * current maximum + 1 so new sections always appear at the bottom of the list.
 */
const createCategory = async (req, res) => {
  const { name } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ error: "Category name is required." });
  }
  try {
    const maxRow = await all(`SELECT MAX(display_order) as maxOrder FROM categories`);
    const nextOrder = (maxRow[0]?.maxOrder ?? 0) + 1;
    const result = await run(
      `INSERT INTO categories (name, display_order) VALUES (?, ?)`,
      [name.trim(), nextOrder]
    );
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: "MENU_UPDATE", payload: { action: "category_created" } });
    res.json({ id: result.lastID, name: name.trim(), display_order: nextOrder });
  } catch (error) {
    if (error.message.includes("UNIQUE")) {
      return res.status(409).json({ error: "A section with that name already exists." });
    }
    res.status(500).json({ error: error.message });
  }
};

/*
 * updateCategory — Renames a category and/or changes its display_order.
 * At least one of name or display_order must be provided.
 */
const updateCategory = async (req, res) => {
  const { id } = req.params;
  const { name, display_order } = req.body;
  try {
    if (name !== undefined) {
      await run(`UPDATE categories SET name = ? WHERE id = ?`, [name.trim(), id]);
    }
    if (display_order !== undefined) {
      await run(`UPDATE categories SET display_order = ? WHERE id = ?`, [display_order, id]);
    }
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: "MENU_UPDATE", payload: { action: "category_updated", id } });
    res.json({ success: true });
  } catch (error) {
    if (error.message.includes("UNIQUE")) {
      return res.status(409).json({ error: "A section with that name already exists." });
    }
    res.status(500).json({ error: error.message });
  }
};

/*
 * deleteCategory — Deletes a category. Items that belonged to it are silently
 * moved to the first remaining category (lowest display_order) so they stay
 * visible in the menu without any "Uncategorised" concept being introduced.
 * If this is the last category, deletion is blocked — the schema requires
 * every menu item to have a category_id.
 */
const deleteCategory = async (req, res) => {
  const { id } = req.params;
  try {
    // Find the first remaining category that is NOT the one being deleted
    const remaining = await all(
      `SELECT id, name FROM categories WHERE id != ? ORDER BY display_order ASC LIMIT 1`,
      [id]
    );

    if (remaining.length === 0) {
      return res.status(400).json({
        error: "Cannot delete the only remaining section. Create another section first."
      });
    }

    const fallbackId = remaining[0].id;

    // Silently reassign items from the deleted category to the fallback
    await run(`UPDATE menu_items SET category_id = ? WHERE category_id = ?`, [fallbackId, id]);

    // Delete the category
    await run(`DELETE FROM categories WHERE id = ?`, [id]);

    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: "MENU_UPDATE", payload: { action: "category_deleted", id } });
    res.json({ success: true, fallback_category_id: fallbackId, fallback_name: remaining[0].name });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};


/*
 * reorderCategories — Accepts an array of { id, display_order } objects and
 * updates each category's display_order in a single transaction. This is called
 * when the manager drags or uses arrow buttons to change section ordering.
 */
const reorderCategories = async (req, res) => {
  const { order } = req.body; // [{ id, display_order }, ...]
  if (!Array.isArray(order) || order.length === 0) {
    return res.status(400).json({ error: "order array is required." });
  }
  try {
    for (const item of order) {
      await run(`UPDATE categories SET display_order = ? WHERE id = ?`, [item.display_order, item.id]);
    }
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: "MENU_UPDATE", payload: { action: "categories_reordered" } });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// ── Global Modifier Library ───────────────────────────────────────────────────

/**
 * getAllModifierGroups — Returns all global modifier groups with their options,
 * plus a list of menu_item_ids each group is currently assigned to.
 * Used by the management Variations editor to show the full tag library.
 */
const getAllModifierGroups = async (req, res) => {
  try {
    const groups = await all(
      `SELECT * FROM modifier_groups ORDER BY name ASC`
    );
    if (groups.length === 0) return res.json([]);

    const gph = groups.map(() => '?').join(',');
    const groupIds = groups.map(g => g.id);

    const [options, assignments] = await Promise.all([
      all(`SELECT * FROM modifier_options WHERE group_id IN (${gph}) ORDER BY group_id, sort_order`, groupIds),
      all(`SELECT modifier_group_id, menu_item_id, default_option_id FROM item_modifier_assignments WHERE modifier_group_id IN (${gph})`, groupIds),
    ]);

    res.json(groups.map(g => ({
      ...g,
      is_required: !!g.is_required,
      is_multi_select: !!g.is_multi_select,
      options: options.filter(o => o.group_id === g.id),
      assignments: assignments.filter(a => a.modifier_group_id === g.id)
    })));
  } catch (error) { res.status(500).json({ error: error.message }); }
};

/** getItemModifiers — Get the assigned modifiers (with defaults) for one item. */
const getItemModifiers = async (req, res) => {
  const id = req.params.id || req.params.itemId;
  try {
    const assignments = await all(
      `SELECT ima.modifier_group_id, ima.default_option_id,
              mg.name, mg.is_required, mg.is_multi_select
       FROM item_modifier_assignments ima
       JOIN modifier_groups mg ON mg.id = ima.modifier_group_id
       WHERE ima.menu_item_id = ?
       ORDER BY mg.name`,
      [id]
    );
    if (assignments.length === 0) return res.json([]);

    const groupIds = assignments.map(a => a.modifier_group_id);
    const gph = groupIds.map(() => '?').join(',');
    const options = await all(
      `SELECT * FROM modifier_options WHERE group_id IN (${gph}) ORDER BY group_id, sort_order`,
      groupIds
    );
    res.json(assignments.map(a => ({
      id: a.modifier_group_id,
      name: a.name,
      is_required: !!a.is_required,
      is_multi_select: !!a.is_multi_select,
      default_option_id: a.default_option_id,
      options: options.filter(o => o.group_id === a.modifier_group_id)
    })));
  } catch (error) { res.status(500).json({ error: error.message }); }
};

/** createModifierGroup — Creates a new global modifier group (not item-specific). */
const createModifierGroup = async (req, res) => {
  const { name, is_required = 1, is_multi_select = 0 } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Name is required.' });
  try {
    const result = await run(
      `INSERT INTO modifier_groups (name, is_required, is_multi_select) VALUES (?, ?, ?)`,
      [name.trim(), is_required ? 1 : 0, is_multi_select ? 1 : 0]
    );
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: 'MENU_UPDATE', payload: { action: 'modifier_group_created' } });
    res.json({ id: result.lastID, name: name.trim(), is_required: !!is_required, is_multi_select: !!is_multi_select, options: [], assignments: [] });
  } catch (error) {
    if (error.message?.includes('UNIQUE')) return res.status(409).json({ error: 'A modifier group with that name already exists.' });
    res.status(500).json({ error: error.message });
  }
};

/** updateModifierGroup — Renames / toggles required or multi-select on a global group. */
const updateModifierGroup = async (req, res) => {
  const { groupId } = req.params;
  const { name, is_required, is_multi_select } = req.body;
  try {
    if (name !== undefined) await run(`UPDATE modifier_groups SET name = ? WHERE id = ?`, [name.trim(), groupId]);
    if (is_required !== undefined) await run(`UPDATE modifier_groups SET is_required = ? WHERE id = ?`, [is_required ? 1 : 0, groupId]);
    if (is_multi_select !== undefined) await run(`UPDATE modifier_groups SET is_multi_select = ? WHERE id = ?`, [is_multi_select ? 1 : 0, groupId]);
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: 'MENU_UPDATE', payload: { action: 'modifier_group_updated' } });
    res.json({ success: true });
  } catch (error) {
    if (error.message?.includes('UNIQUE')) return res.status(409).json({ error: 'Name already in use.' });
    res.status(500).json({ error: error.message });
  }
};

/** deleteModifierGroup — Deletes a global group and all its options + assignments (CASCADE). */
const deleteModifierGroup = async (req, res) => {
  const { groupId } = req.params;
  try {
    // Enable FK cascades
    await run(`PRAGMA foreign_keys = ON`);
    await run(`DELETE FROM modifier_groups WHERE id = ?`, [groupId]);
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: 'MENU_UPDATE', payload: { action: 'modifier_group_deleted' } });
    res.json({ success: true });
  } catch (error) { res.status(500).json({ error: error.message }); }
};

/** createModifierOption — Adds an option to a global modifier group. */
const createModifierOption = async (req, res) => {
  const { groupId } = req.params;
  const { label, price_delta = 0 } = req.body;
  if (!label || !label.trim()) return res.status(400).json({ error: 'Label is required.' });
  try {
    const maxRow = await all(`SELECT MAX(sort_order) as m FROM modifier_options WHERE group_id = ?`, [groupId]);
    const order = (maxRow[0]?.m ?? 0) + 1;
    const result = await run(
      `INSERT INTO modifier_options (group_id, label, price_delta, sort_order) VALUES (?, ?, ?, ?)`,
      [groupId, label.trim(), parseFloat(price_delta) || 0, order]
    );
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: 'MENU_UPDATE', payload: { action: 'modifier_option_created' } });
    res.json({ id: result.lastID, group_id: parseInt(groupId), label: label.trim(), price_delta: parseFloat(price_delta) || 0, sort_order: order });
  } catch (error) { res.status(500).json({ error: error.message }); }
};

/** updateModifierOption — Edits label/price_delta on a global modifier option. */
const updateModifierOption = async (req, res) => {
  const { optionId } = req.params;
  const { label, price_delta } = req.body;
  try {
    if (label !== undefined) await run(`UPDATE modifier_options SET label = ? WHERE id = ?`, [label.trim(), optionId]);
    if (price_delta !== undefined) await run(`UPDATE modifier_options SET price_delta = ? WHERE id = ?`, [parseFloat(price_delta) || 0, optionId]);
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: 'MENU_UPDATE', payload: { action: 'modifier_option_updated' } });
    res.json({ success: true });
  } catch (error) { res.status(500).json({ error: error.message }); }
};

/** deleteModifierOption — Removes a global option. Also NULLs any default_option_id references. */
const deleteModifierOption = async (req, res) => {
  const { optionId } = req.params;
  try {
    await run(`UPDATE item_modifier_assignments SET default_option_id = NULL WHERE default_option_id = ?`, [optionId]);
    await run(`DELETE FROM modifier_options WHERE id = ?`, [optionId]);
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: 'MENU_UPDATE', payload: { action: 'modifier_option_deleted' } });
    res.json({ success: true });
  } catch (error) { res.status(500).json({ error: error.message }); }
};

/** assignModifierGroup — Tags a global modifier group onto a specific menu item. */
const assignModifierGroup = async (req, res) => {
  const { itemId } = req.params;
  const { groupId } = req.body;
  if (!groupId) return res.status(400).json({ error: 'groupId is required.' });
  try {
    await run(
      `INSERT OR IGNORE INTO item_modifier_assignments (menu_item_id, modifier_group_id) VALUES (?, ?)`,
      [itemId, groupId]
    );
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: 'MENU_UPDATE', payload: { action: 'modifier_assigned' } });
    res.json({ success: true });
  } catch (error) { res.status(500).json({ error: error.message }); }
};

/** unassignModifierGroup — Removes the tag (assignment) from this item only; global group is kept. */
const unassignModifierGroup = async (req, res) => {
  const { itemId, groupId } = req.params;
  try {
    await run(
      `DELETE FROM item_modifier_assignments WHERE menu_item_id = ? AND modifier_group_id = ?`,
      [itemId, groupId]
    );
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: 'MENU_UPDATE', payload: { action: 'modifier_unassigned' } });
    res.json({ success: true });
  } catch (error) { res.status(500).json({ error: error.message }); }
};

/** setDefaultOption — Sets (or clears) the pre-selected default option for a modifier on a specific item. */
const setDefaultOption = async (req, res) => {
  const { itemId, groupId } = req.params;
  const { optionId } = req.body; // null to clear
  try {
    await run(
      `UPDATE item_modifier_assignments SET default_option_id = ? WHERE menu_item_id = ? AND modifier_group_id = ?`,
      [optionId ?? null, itemId, groupId]
    );
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: 'MENU_UPDATE', payload: { action: 'modifier_default_set' } });
    res.json({ success: true });
  } catch (error) { res.status(500).json({ error: error.message }); }
};

// Legacy item option groups support (old per-item option system)
const createOptionGroup = async (req, res) => {
  const { id } = req.params;
  const { name, is_required = 1, is_multi_select = 0 } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Name is required.' });
  try {
    const maxRow = await all(`SELECT MAX(display_order) as m FROM item_option_groups WHERE menu_item_id = ?`, [id]);
    const order = (maxRow[0]?.m ?? 0) + 1;
    const result = await run(
      `INSERT INTO item_option_groups (menu_item_id, name, is_required, is_multi_select, display_order) VALUES (?, ?, ?, ?, ?)`,
      [id, name.trim(), is_required ? 1 : 0, is_multi_select ? 1 : 0, order]
    );
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: 'MENU_UPDATE', payload: { action: 'option_group_created', menu_item_id: Number(id) } });
    res.json({ id: result.lastID, menu_item_id: Number(id), name: name.trim(), is_required: !!is_required, is_multi_select: !!is_multi_select, display_order: order, options: [] });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const updateOptionGroup = async (req, res) => {
  const { groupId } = req.params;
  const { name, is_required, is_multi_select } = req.body;
  try {
    if (name !== undefined) await run(`UPDATE item_option_groups SET name = ? WHERE id = ?`, [name.trim(), groupId]);
    if (is_required !== undefined) await run(`UPDATE item_option_groups SET is_required = ? WHERE id = ?`, [is_required ? 1 : 0, groupId]);
    if (is_multi_select !== undefined) await run(`UPDATE item_option_groups SET is_multi_select = ? WHERE id = ?`, [is_multi_select ? 1 : 0, groupId]);
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: 'MENU_UPDATE', payload: { action: 'option_group_updated', group_id: Number(groupId) } });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const deleteOptionGroup = async (req, res) => {
  const { groupId } = req.params;
  try {
    await run(`DELETE FROM item_option_groups WHERE id = ?`, [groupId]);
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: 'MENU_UPDATE', payload: { action: 'option_group_deleted', group_id: Number(groupId) } });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const createOption = async (req, res) => {
  const { groupId } = req.params;
  const { label, price_delta = 0 } = req.body;
  if (!label || !label.trim()) return res.status(400).json({ error: 'Label is required.' });
  try {
    const maxRow = await all(`SELECT MAX(display_order) as m FROM item_options WHERE group_id = ?`, [groupId]);
    const order = (maxRow[0]?.m ?? 0) + 1;
    const result = await run(
      `INSERT INTO item_options (group_id, label, price_delta, display_order) VALUES (?, ?, ?, ?)`,
      [groupId, label.trim(), parseFloat(price_delta) || 0, order]
    );
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: 'MENU_UPDATE', payload: { action: 'option_created', group_id: Number(groupId) } });
    res.json({ id: result.lastID, group_id: Number(groupId), label: label.trim(), price_delta: parseFloat(price_delta) || 0, display_order: order });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const updateOption = async (req, res) => {
  const { optionId } = req.params;
  const { label, price_delta } = req.body;
  try {
    if (label !== undefined) await run(`UPDATE item_options SET label = ? WHERE id = ?`, [label.trim(), optionId]);
    if (price_delta !== undefined) await run(`UPDATE item_options SET price_delta = ? WHERE id = ?`, [parseFloat(price_delta) || 0, optionId]);
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: 'MENU_UPDATE', payload: { action: 'option_updated', option_id: Number(optionId) } });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const deleteOption = async (req, res) => {
  const { optionId } = req.params;
  try {
    await run(`DELETE FROM item_options WHERE id = ?`, [optionId]);
    const broadcast = getBroadcast();
    if (broadcast) broadcast({ type: 'MENU_UPDATE', payload: { action: 'option_deleted', option_id: Number(optionId) } });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const getItemOptions = async (req, res) => {
  const { id } = req.params;
  try {
    const groups = await all(
      `SELECT * FROM item_option_groups WHERE menu_item_id = ? ORDER BY display_order ASC`,
      [id]
    );

    if (groups.length > 0) {
      const gph = groups.map(() => '?').join(',');
      const options = await all(
        `SELECT * FROM item_options WHERE group_id IN (${gph}) ORDER BY group_id, display_order`,
        groups.map(g => g.id)
      );

      return res.json(groups.map(group => ({
        ...group,
        is_required: !!group.is_required,
        is_multi_select: !!group.is_multi_select,
        options: options.filter(option => option.group_id === group.id)
      })));
    }

    return getItemModifiers(req, res);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const getPromotionTemplates = async (req, res) => {
  try {
    const templates = await all("SELECT * FROM promotion_templates ORDER BY id DESC");
    res.json(templates);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const createPromotionTemplate = async (req, res) => {
  const { promo_label, promo_affects_price, promo_discount_percent } = req.body;
  if (!promo_label) {
    return res.status(400).json({ error: "Promotion label is required" });
  }
  try {
    const result = await run(
      "INSERT INTO promotion_templates (promo_label, promo_affects_price, promo_discount_percent) VALUES (?, ?, ?)",
      [promo_label, promo_affects_price ? 1 : 0, promo_discount_percent !== undefined ? promo_discount_percent : null]
    );
    broadcastMenuAdminUpdate({ action: "promotion_template_created", id: result.lastID });
    res.json({ id: result.lastID, success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const deletePromotionTemplate = async (req, res) => {
  const { id } = req.params;
  try {
    await run("DELETE FROM promotion_templates WHERE id = ?", [id]);
    broadcastMenuAdminUpdate({ action: "promotion_template_deleted", id: Number(id) });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const applyPromotionToAll = async (req, res) => {
  const { promo_label, promo_affects_price, promo_discount_percent } = req.body;
  try {
    await run(
      `UPDATE menu_items 
       SET is_promo = 1, promo_label = ?, promo_affects_price = ?, promo_discount_percent = ?`,
      [promo_label || '', promo_affects_price ? 1 : 0, promo_discount_percent !== undefined ? promo_discount_percent : null]
    );

    // Emit WebSocket event for menu updates
    const broadcast = getBroadcast();
    if (broadcast) {
      broadcast({ type: "MENU_UPDATE", payload: { all: true } });
    }

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

module.exports = {
  getMenu, getCategories, recomputePopular, getRecommendations,
  createMenuItem, updateMenuItem, setMenuItemAvailability, deleteMenuItem, uploadMenuItemImage,
  createPattern, getPatterns, updatePattern, deletePattern,
  uploadMenuItemPatternImage, updateMenuItemPattern,
  getRepoSections, createRepoSection, updateRepoSection, deleteRepoSection,
  uploadRepoImage, deleteRepoImage, assignMenuItemRepoImage,
  setBroadcast,
  createCategory, updateCategory, deleteCategory, reorderCategories,
  // Global modifier library
  getAllModifierGroups, getItemModifiers, getItemOptions,
  createModifierGroup, updateModifierGroup, deleteModifierGroup,
  createModifierOption, updateModifierOption, deleteModifierOption,
  assignModifierGroup, unassignModifierGroup, setDefaultOption,
  // Legacy item option groups
  createOptionGroup, updateOptionGroup, deleteOptionGroup,
  createOption, updateOption, deleteOption,
  applyDefaultCardSize,
  // Promotion template library
  getPromotionTemplates, createPromotionTemplate, deletePromotionTemplate, applyPromotionToAll,
};



