import { PURCHASE_PAGE_SIZE, type PurchaseFilters, type PurchaseInput } from "../../purchases/input.ts";
import { isUuid, type Db } from "../types.ts";

const SELECT_FIELDS = `id::text AS id, merchant, order_number AS "orderNumber", purchased_on::text AS "purchasedOn", currency,
  total::text AS total, shipping::text AS shipping, discount::text AS discount, payment_method AS "paymentMethod",
  card_issuer AS "cardIssuer", card_last4 AS "cardLast4", items, shopit_label AS "shopitLabel"`;

export type Purchase = Omit<PurchaseInput, "orderNumber" | "shipping" | "discount" | "paymentMethod" | "cardIssuer" | "cardLast4"> & {
  id: string;
  orderNumber: string | null;
  shipping: string | null;
  discount: string | null;
  paymentMethod: string | null;
  cardIssuer: string | null;
  cardLast4: string | null;
  shopitLabel: string | null;
};

type Totals = { currency: string; total: string; count: number };
type PurchasePage = { purchases: Purchase[]; totals: Totals[] };

export async function listPurchases(db: Db, userId: string, filters: PurchaseFilters): Promise<PurchasePage> {
  const params: unknown[] = [userId];
  const conditions = ["user_id = $1"];
  const add = (value: string | number) => `$${params.push(value)}`;
  if (filters.q) {
    const phrase = add(filters.q);
    conditions.push(`(strpos(lower(merchant), lower(${phrase})) > 0 OR strpos(lower(coalesce(order_number, '')), lower(${phrase})) > 0 OR
      EXISTS (SELECT 1 FROM jsonb_array_elements(items) AS item WHERE strpos(lower(item->>'name'), lower(${phrase})) > 0))`);
  }
  if (filters.from) conditions.push(`purchased_on >= ${add(filters.from)}::date`);
  if (filters.to) conditions.push(`purchased_on <= ${add(filters.to)}::date`);
  const currency = filters.currency || (filters.minTotal || filters.maxTotal ? "KRW" : "");
  if (currency) conditions.push(`currency = ${add(currency)}`);
  if (filters.minTotal) conditions.push(`total >= ${add(filters.minTotal)}::numeric`);
  if (filters.maxTotal) conditions.push(`total <= ${add(filters.maxTotal)}::numeric`);
  if (filters.card) {
    const card = add(filters.card);
    conditions.push(`(strpos(lower(coalesce(card_issuer, '')), lower(${card})) > 0 OR card_last4 = ${card})`);
  }
  if (filters.payment) conditions.push(`strpos(lower(coalesce(payment_method, '')), lower(${add(filters.payment)})) > 0`);
  const offset = add((filters.page - 1) * PURCHASE_PAGE_SIZE);

  const result = await db.query<PurchasePage>(`WITH matched AS (
    SELECT * FROM myfp.purchases WHERE ${conditions.join(" AND ")}
  ), purchase_page AS (
    SELECT ${SELECT_FIELDS}, created_at FROM matched ORDER BY purchased_on DESC, created_at DESC, id DESC
    LIMIT ${PURCHASE_PAGE_SIZE} OFFSET ${offset}
  ), sums AS (
    SELECT currency, sum(total)::text AS total, count(*)::int AS count FROM matched GROUP BY currency
  )
  SELECT coalesce((SELECT jsonb_agg(to_jsonb(p) - 'created_at' ORDER BY p."purchasedOn" DESC, p.created_at DESC, p.id DESC) FROM purchase_page AS p), '[]') AS purchases,
    coalesce((SELECT jsonb_agg(s ORDER BY currency) FROM sums AS s), '[]') AS totals`, params);
  return result.rows[0] ?? { purchases: [], totals: [] };
}

export async function getPurchase(db: Db, userId: string, id: string): Promise<Purchase | null> {
  if (!isUuid(id)) return null;
  const result = await db.query<Purchase>(`SELECT ${SELECT_FIELDS} FROM myfp.purchases WHERE user_id = $1 AND id = $2`, [userId, id]);
  return result.rows[0] ?? null;
}

export async function purchaseExportRows(db: Db, userId: string): Promise<Purchase[]> {
  const result = await db.query<Purchase>(`SELECT ${SELECT_FIELDS} FROM myfp.purchases WHERE user_id = $1 ORDER BY purchased_on DESC, created_at DESC, id DESC`, [userId]);
  return result.rows;
}

function values(input: PurchaseInput) {
  return [input.merchant, input.orderNumber || null, input.purchasedOn, input.currency, input.total, input.shipping ?? null,
    input.discount ?? null, input.paymentMethod || null, input.cardIssuer || null, input.cardLast4 || null, JSON.stringify(input.items)];
}

export async function createPurchase(db: Db, userId: string, input: PurchaseInput, shopitLabel: string | null = null): Promise<{ id: string; duplicate: boolean } | null> {
  const created = await db.query<{ id: string }>(`INSERT INTO myfp.purchases (user_id, merchant, order_number, purchased_on, currency, total,
    shipping, discount, payment_method, card_issuer, card_last4, items, shopit_label)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
    ON CONFLICT (user_id, lower(merchant), lower(order_number)) WHERE order_number IS NOT NULL DO NOTHING RETURNING id::text AS id`, [userId, ...values(input), shopitLabel]);
  if (created.rows[0]) return { id: created.rows[0].id, duplicate: false };
  const existing = await db.query<{ id: string }>(`SELECT id::text AS id FROM myfp.purchases WHERE user_id = $1
    AND lower(merchant) = lower($2) AND lower(order_number) = lower($3)`, [userId, input.merchant, input.orderNumber]);
  return existing.rows[0] ? { id: existing.rows[0].id, duplicate: true } : null;
}

export async function updatePurchase(db: Db, userId: string, id: string, input: PurchaseInput): Promise<boolean> {
  if (!isUuid(id)) return false;
  const result = await db.query(`UPDATE myfp.purchases SET merchant = $3, order_number = $4, purchased_on = $5, currency = $6,
    total = $7, shipping = $8, discount = $9, payment_method = $10, card_issuer = $11, card_last4 = $12, items = $13
    WHERE user_id = $1 AND id = $2`, [userId, id, ...values(input)]);
  return result.rowCount === 1;
}

export async function deletePurchase(db: Db, userId: string, id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  const result = await db.query("DELETE FROM myfp.purchases WHERE user_id = $1 AND id = $2", [userId, id]);
  return result.rowCount === 1;
}
