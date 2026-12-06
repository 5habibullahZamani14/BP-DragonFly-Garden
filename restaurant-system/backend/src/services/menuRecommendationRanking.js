const MIN_CO_OCCURRING_ORDERS = 3;

const buildRecommendationPairQuery = (cartItemIds) => {
  const cartPlaceholders = cartItemIds.map(() => "?").join(",");

  return {
    sql: `
      WITH eligible_orders AS (
        SELECT id
        FROM orders
        WHERE created_at >= datetime('now', '-180 days')
          AND (payment_status = 'paid' OR status = 'archived')
          AND status <> 'cancelled'
      ),
      cart_support AS (
        SELECT oi.menu_item_id AS item_id, COUNT(DISTINCT oi.order_id) AS order_count
        FROM order_items oi
        INNER JOIN eligible_orders eo ON eo.id = oi.order_id
        WHERE oi.menu_item_id IN (${cartPlaceholders})
        GROUP BY oi.menu_item_id
      ),
      candidate_support AS (
        SELECT oi.menu_item_id AS item_id, COUNT(DISTINCT oi.order_id) AS order_count
        FROM order_items oi
        INNER JOIN eligible_orders eo ON eo.id = oi.order_id
        GROUP BY oi.menu_item_id
      ),
      eligible_order_count AS (
        SELECT COUNT(*) AS order_count FROM eligible_orders
      )
      SELECT
        mi.id,
        mi.name,
        mi.price,
        mi.image_url,
        cart_support.order_count AS cart_orders,
        candidate_support.order_count AS candidate_orders,
        eligible_order_count.order_count AS total_orders,
        COUNT(DISTINCT eo.id) AS co_occurrences
      FROM eligible_orders eo
      INNER JOIN order_items cart_item ON cart_item.order_id = eo.id
      INNER JOIN cart_support ON cart_support.item_id = cart_item.menu_item_id
      INNER JOIN order_items candidate_item ON candidate_item.order_id = eo.id
      INNER JOIN menu_items mi
        ON mi.id = candidate_item.menu_item_id
        AND mi.is_available = 1
      INNER JOIN candidate_support ON candidate_support.item_id = mi.id
      CROSS JOIN eligible_order_count
      WHERE mi.id NOT IN (${cartPlaceholders})
      GROUP BY cart_item.menu_item_id, mi.id
      HAVING COUNT(DISTINCT eo.id) >= ?
    `,
    params: [...cartItemIds, ...cartItemIds, MIN_CO_OCCURRING_ORDERS],
  };
};

const buildRecommendationFallbackQuery = (excludedItemIds, limit) => {
  const excludedPlaceholders = excludedItemIds.map(() => "?").join(",");

  return {
    sql: `
      WITH eligible_orders AS (
        SELECT id
        FROM orders
        WHERE created_at >= datetime('now', '-180 days')
          AND (payment_status = 'paid' OR status = 'archived')
          AND status <> 'cancelled'
      )
      SELECT mi.id, mi.name, mi.price, mi.image_url, SUM(oi.quantity) AS total_sold
      FROM order_items oi
      INNER JOIN eligible_orders eo ON eo.id = oi.order_id
      INNER JOIN menu_items mi ON oi.menu_item_id = mi.id
      WHERE mi.id NOT IN (${excludedPlaceholders})
        AND mi.is_available = 1
      GROUP BY mi.id
      ORDER BY total_sold DESC, mi.name COLLATE NOCASE ASC
      LIMIT ?
    `,
    params: [...excludedItemIds, limit],
  };
};

const rankRecommendationPairs = (pairs) => {
  const candidates = new Map();

  for (const pair of pairs) {
    const itemId = Number(pair.id);
    const coOccurrences = Number(pair.co_occurrences);
    const cartOrders = Number(pair.cart_orders);
    const candidateOrders = Number(pair.candidate_orders);
    const totalOrders = Number(pair.total_orders);

    if (
      !Number.isSafeInteger(itemId) ||
      ![coOccurrences, cartOrders, candidateOrders, totalOrders].every(Number.isFinite) ||
      coOccurrences < MIN_CO_OCCURRING_ORDERS ||
      cartOrders <= 0 ||
      candidateOrders <= 0 ||
      totalOrders <= 0
    ) {
      continue;
    }

    const confidence = coOccurrences / cartOrders;
    const lift = (coOccurrences * totalOrders) / (cartOrders * candidateOrders);
    if (lift <= 1) continue;

    const score = confidence * Math.log(lift);
    const candidate = candidates.get(itemId) ?? {
      id: itemId,
      name: pair.name,
      price: pair.price,
      image_url: pair.image_url,
      co_occurrences: 0,
      score: 0,
    };

    candidate.co_occurrences = Math.max(candidate.co_occurrences, coOccurrences);
    candidate.score += score;
    candidates.set(itemId, candidate);
  }

  return [...candidates.values()]
    .sort((left, right) =>
      right.score - left.score ||
      right.co_occurrences - left.co_occurrences ||
      left.name.localeCompare(right.name)
    )
    .slice(0, 3)
    .map(({ score: _score, ...recommendation }) => recommendation);
};

module.exports = {
  MIN_CO_OCCURRING_ORDERS,
  buildRecommendationFallbackQuery,
  buildRecommendationPairQuery,
  rankRecommendationPairs,
};
