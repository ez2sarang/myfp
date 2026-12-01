import { isUuid, type Db } from "../types.ts";

export const MAX_SHOPIT_CONNECTIONS = 10;

type Connection = { id: string; label: string; expiresOn: string; lastUsedOn: string | null };
type ShopitWriter = Pick<Connection, "id" | "label"> & { userId: string };

// A transaction must cover both the per-user limit and insertion.
export async function addShopitConnection(db: Db, userId: string, label: string, hash: string): Promise<string | null> {
  const owner = await db.query("SELECT id FROM myfp.users WHERE id = $1 AND status = 'active' FOR UPDATE", [userId]);
  if (!owner.rows.length) return null;
  await db.query("DELETE FROM myfp.shopit_connections WHERE user_id = $1 AND expires_at <= now()", [userId]);
  const result = await db.query<{ id: string }>(`INSERT INTO myfp.shopit_connections (user_id, label, token_hash, expires_at)
    SELECT $1, $2, $3, now() + interval '180 days'
    WHERE (SELECT count(*) FROM myfp.shopit_connections WHERE user_id = $1) < $4 RETURNING id::text AS id`, [userId, label, hash, MAX_SHOPIT_CONNECTIONS]);
  return result.rows[0]?.id ?? null;
}

export async function listShopitConnections(db: Db, userId: string): Promise<Connection[]> {
  const result = await db.query<Connection>(`SELECT id::text AS id, label,
    to_char(expires_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS "expiresOn",
    to_char(last_used_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD HH24:MI') AS "lastUsedOn"
    FROM myfp.shopit_connections WHERE user_id = $1 AND expires_at > now() ORDER BY created_at DESC`, [userId]);
  return result.rows;
}

export async function revokeShopitConnection(db: Db, userId: string, id: string): Promise<void> {
  if (isUuid(id)) await db.query("DELETE FROM myfp.shopit_connections WHERE user_id = $1 AND id = $2", [userId, id]);
}

export async function revokeShopitToken(db: Db, hash: string): Promise<void> {
  await db.query("DELETE FROM myfp.shopit_connections WHERE token_hash = $1", [hash]);
}

// Keep the account → connection lock order used by account deletion and connection creation.
export async function findShopitWriter(db: Db, hash: string): Promise<ShopitWriter | null> {
  const reference = await db.query<{ userId: string }>(`SELECT user_id::text AS "userId" FROM myfp.shopit_connections
    WHERE token_hash = $1 AND expires_at > now()`, [hash]);
  const id = reference.rows[0]?.userId;
  if (!id) return null;
  const user = await db.query("SELECT id FROM myfp.users WHERE id = $1 AND status = 'active' FOR NO KEY UPDATE", [id]);
  if (!user.rows.length) return null;
  const result = await db.query<ShopitWriter>(`SELECT c.id::text AS id, c.label, c.user_id::text AS "userId"
    FROM myfp.shopit_connections c WHERE c.token_hash = $1 AND c.user_id = $2 AND c.expires_at > now() FOR UPDATE`, [hash, id]);
  return result.rows[0] ?? null;
}

export async function claimShopitReceipt(db: Db, userId: string, receiptHash: string): Promise<boolean> {
  const result = await db.query(`INSERT INTO myfp.shopit_seen_orders (user_id, receipt_hash) VALUES ($1, $2)
    ON CONFLICT DO NOTHING RETURNING receipt_hash`, [userId, receiptHash]);
  return result.rows.length > 0;
}

export async function useShopitConnection(db: Db, id: string): Promise<void> {
  await db.query("UPDATE myfp.shopit_connections SET last_used_at = now() WHERE id = $1", [id]);
}
