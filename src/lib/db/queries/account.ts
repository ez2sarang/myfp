// 내 데이터 전체 삭제 (서버 전용, Db 주입). 사용자 계정(로그인)은 남기고 사용자가 입력한 재무 데이터(고정지출·덮어쓰기·예정지출·자산/부채)·순자산 스냅샷·공유 링크를 지운다.
// 호출하는 쪽이 트랜잭션으로 감싼다. 감사 기록에는 지운 건수만 남긴다.
import type { Db } from "../types.ts";
import { writeAudit } from "./audit.ts";
import { leaveHousehold } from "./household.ts";

export async function deleteAllUserData(db: Db, userId: string): Promise<{ fixed: number; balances: number; shares: number; purchases: number }> {
  // 월 단위 모델(0006) 테이블은 마이그레이션이 적용된 뒤에만 있다. 있으면 함께 지운다(덮어쓰기는 고정지출보다 먼저).
  const tables = await db.query<{ overrides: boolean; planned: boolean; purchases: boolean; shopit: boolean; seen: boolean }>(
    `SELECT to_regclass('myfp.fixed_overrides') IS NOT NULL AS overrides, to_regclass('myfp.planned_expenses') IS NOT NULL AS planned,
      to_regclass('myfp.purchases') IS NOT NULL AS purchases, to_regclass('myfp.shopit_connections') IS NOT NULL AS shopit,
      to_regclass('myfp.shopit_seen_orders') IS NOT NULL AS seen`,
  );
  if (tables.rows[0]?.shopit === true) {
    await db.query("SELECT id FROM myfp.users WHERE id = $1 FOR NO KEY UPDATE", [userId]);
    await db.query("DELETE FROM myfp.shopit_connections WHERE user_id = $1", [userId]);
  }
  if (tables.rows[0]?.seen === true) await db.query("DELETE FROM myfp.shopit_seen_orders WHERE user_id = $1", [userId]);
  if (tables.rows[0]?.overrides === true) await db.query("DELETE FROM myfp.fixed_overrides WHERE user_id = $1", [userId]);
  if (tables.rows[0]?.planned === true) await db.query("DELETE FROM myfp.planned_expenses WHERE user_id = $1", [userId]);
  const purchases = tables.rows[0]?.purchases === true ? await db.query("DELETE FROM myfp.purchases WHERE user_id = $1", [userId]) : null;
  const fixed = await db.query("DELETE FROM myfp.fixed_expenses WHERE user_id = $1", [userId]);
  const balances = await db.query("DELETE FROM myfp.balance_items WHERE user_id = $1", [userId]);
  const shares = await db.query("DELETE FROM myfp.share_links WHERE user_id = $1", [userId]);
  await db.query("DELETE FROM myfp.balance_snapshots WHERE user_id = $1", [userId]);
  const counts = { fixed: fixed.rowCount ?? 0, balances: balances.rowCount ?? 0, shares: shares.rowCount ?? 0, purchases: purchases?.rowCount ?? 0 };
  await writeAudit(db, { actorUserId: userId, action: "data.delete_all", targetType: "user", targetKey: userId, after: counts });
  return counts;
}

export type DeleteAccountResult = { ok: true } | { ok: false; reason: "not_found" | "last_admin" };

/**
 * 계정 자기 삭제: 재무 데이터·스냅샷·공유 링크·로그인 연결(accounts)·사용자 행을 지운다. 호출하는 쪽이 트랜잭션으로 감싼다.
 * 마지막 활성 관리자는 지울 수 없다. 감사 기록에는 사용자 id(문자열)와 지운 건수만 남는다(이름·이메일·금액 없음).
 * 모든 쿼리는 세션 사용자 id 하나로만 범위가 묶인다.
 */
export async function deleteAccount(db: Db, userId: string): Promise<DeleteAccountResult> {
  // 관리자 목록을 잠가 동시에 두 관리자가 스스로를 지워 0명이 되는 경쟁을 막는다.
  const admins = await db.query<{ id: string }>("SELECT id::text AS id FROM myfp.users WHERE role = 'admin' AND status = 'active' FOR UPDATE");
  const me = await db.query<{ role: string; status: string }>("SELECT role, status FROM myfp.users WHERE id = $1 FOR UPDATE", [userId]);
  const row = me.rows[0];
  if (!row) return { ok: false, reason: "not_found" };
  if (row.role === "admin" && row.status === "active" && admins.rows.every((a) => a.id === userId)) return { ok: false, reason: "last_admin" };
  // 함께 보기 그룹(0008)이 있으면 먼저 나간다: 방장이면 가장 먼저 가입한 구성원에게 승계, 남는 사람이 없으면 그룹·초대 삭제.
  const groups = await db.query<{ present: boolean }>("SELECT to_regclass('myfp.household_members') IS NOT NULL AS present");
  if (groups.rows[0]?.present === true) await leaveHousehold(db, userId);
  const counts = await deleteAllUserData(db, userId);
  await db.query("DELETE FROM myfp.accounts WHERE user_id = $1", [userId]);
  await writeAudit(db, { actorUserId: null, action: "user.delete_self", targetType: "user", targetKey: userId, after: counts });
  await db.query("DELETE FROM myfp.users WHERE id = $1", [userId]);
  return { ok: true };
}
