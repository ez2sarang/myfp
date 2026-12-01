// 로그인 시 사용자 생성·연결·갱신. 정책 판정(decideProvision)은 순수 함수이고 여기서는 그 결과를 하나의 트랜잭션에서 DB 에 반영한다.
import type { Db } from "../types.ts";
import { canLinkByEmail, decideProvision, parseMaxActiveUsers, parseSignupMode, type UserRole, type UserStatus } from "../../auth-core/provision.ts";
import { normalizeEmail, type AuthProviderId } from "../../auth-core/admin-emails.ts";
import { writeAudit } from "./audit.ts";

export interface ProvisionRequest {
  provider: string;
  accountId: string;
  email: string | null;
  name: string | null;
  image: string | null;
  adminEmailsRaw: string | undefined;
  /** 검증된 이메일이 다른 사용자에게 있어도 로그인 중 자동 연결을 허용하지 않는 경로에서 false. */
  allowEmailLink?: boolean;
  /** env SIGNUP_MODE 원문 (open 기본, 그 밖은 approval) */
  signupModeRaw?: string | undefined;
  /** env MAX_ACTIVE_USERS 원문 (기본 200) */
  maxActiveUsersRaw?: string | undefined;
}

export type ProvisionOutcome =
  | { allowed: false; reason: "blocked" | "invalid_account" | "unsupported_provider" | "account_conflict" }
  | { allowed: true; userId: string; status: UserStatus; action: "login" | "link" | "create" };

interface UserRow {
  id: string;
  status: UserStatus;
  role: UserRole;
}

async function lockIdentity(db: Db, provider: string, accountId: string): Promise<void> {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [JSON.stringify(["myfp.accounts", provider, accountId])]);
}

/** 호출하는 쪽이 BEGIN/COMMIT 으로 감싸서 쓴다 (withTransaction). */
export async function provisionUser(db: Db, req: ProvisionRequest): Promise<ProvisionOutcome> {
  await lockIdentity(db, req.provider, req.accountId);
  const email = normalizeEmail(req.email);
  const linked = await db.query<UserRow>(
    `SELECT u.id::text AS id, u.status, u.role
       FROM myfp.accounts a JOIN myfp.users u ON u.id = a.user_id
      WHERE a.provider = $1 AND a.provider_account_id = $2
      FOR UPDATE OF u`,
    [req.provider, req.accountId],
  );
  let emailMatch: UserRow | undefined;
  if (!linked.rows[0] && email && canLinkByEmail(req.provider, email)) {
    const found = await db.query<UserRow>(
      "SELECT id::text AS id, status, role FROM myfp.users WHERE lower(email) = $1 FOR UPDATE",
      [email],
    );
    emailMatch = found.rows[0];
    if (emailMatch && req.allowEmailLink === false) return { allowed: false, reason: "account_conflict" };
  }

  // 신규 생성이 될 때만 활성 사용자 수를 센다 (동시 가입 경쟁으로 상한을 조금 넘을 수 있다 — 상한은 남용 완화 장치다).
  let capacityFull = false;
  if (!linked.rows[0] && !emailMatch) {
    const active = await db.query<{ n: string }>("SELECT count(*)::text AS n FROM myfp.users WHERE status = 'active'");
    capacityFull = Number(active.rows[0]?.n ?? 0) >= parseMaxActiveUsers(req.maxActiveUsersRaw);
  }

  const decision = decideProvision({
    provider: req.provider,
    accountId: req.accountId,
    email,
    linked: linked.rows[0] ?? null,
    emailMatch: emailMatch ?? null,
    adminEmailsRaw: req.adminEmailsRaw,
    signupMode: parseSignupMode(req.signupModeRaw),
    capacityFull,
  });
  if (decision.deny) return { allowed: false, reason: decision.reason };

  let userId: string;
  if (decision.action === "login") {
    userId = (linked.rows[0] as UserRow).id;
  } else if (decision.action === "link") {
    userId = (emailMatch as UserRow).id;
    await db.query(
      "INSERT INTO myfp.accounts (provider, provider_account_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [req.provider, req.accountId, userId],
    );
    await writeAudit(db, { actorUserId: null, action: "user.link_account", targetType: "user", targetKey: userId, after: { provider: req.provider } });
  } else {
    const created = await db.query<{ id: string }>(
      `INSERT INTO myfp.users (email, name, image, status, role, last_login_at)
       VALUES ($1, $2, $3, $4, $5, now()) RETURNING id::text AS id`,
      [canLinkByEmail(req.provider, email) ? email : null, req.name, req.image, decision.status, decision.ensureAdmin ? "admin" : "member"],
    );
    userId = (created.rows[0] as { id: string }).id;
    await db.query("INSERT INTO myfp.accounts (provider, provider_account_id, user_id) VALUES ($1, $2, $3)", [
      req.provider,
      req.accountId,
      userId,
    ]);
    await writeAudit(db, {
      actorUserId: null,
      action: "user.signup",
      targetType: "user",
      targetKey: userId,
      after: { provider: req.provider, status: decision.status, role: decision.ensureAdmin ? "admin" : "member", reason: decision.reason },
    });
  }

  // 이름·사진은 공급자 값이 있을 때만 갱신한다. 이메일·상태는 로그인으로 바꾸지 않는다.
  await db.query(
    `UPDATE myfp.users SET name = COALESCE($2, name), image = COALESCE($3, image), last_login_at = now() WHERE id = $1`,
    [userId, req.name, req.image],
  );
  if (decision.ensureAdmin && decision.action !== "create") {
    const promoted = await db.query("UPDATE myfp.users SET role = 'admin' WHERE id = $1 AND role <> 'admin' RETURNING id", [userId]);
    if ((promoted.rowCount ?? 0) > 0) {
      await writeAudit(db, { actorUserId: null, action: "user.role", targetType: "user", targetKey: userId, after: { role: "admin", reason: "ADMIN_EMAILS" } });
    }
  }
  return { allowed: true, userId, status: decision.status, action: decision.action };
}

/** 로그인 직후 JWT 에 넣을 DB 사용자 id 를 (공급자, 계정 id) 로 찾는다. */
export async function findUserId(db: Db, provider: string, accountId: string): Promise<string | null> {
  const res = await db.query<{ id: string }>(
    "SELECT user_id::text AS id FROM myfp.accounts WHERE provider = $1 AND provider_account_id = $2",
    [provider, accountId],
  );
  return res.rows[0]?.id ?? null;
}

export async function listAccountProviders(db: Db, userId: string): Promise<AuthProviderId[]> {
  const result = await db.query<{ provider: AuthProviderId }>("SELECT DISTINCT provider FROM myfp.accounts WHERE user_id = $1", [userId]);
  return result.rows.map(({ provider }) => provider);
}

/** 활성 세션과 새 공급자 인증을 모두 확인한 뒤 하나의 트랜잭션에서 실행한다. */
export async function attachSocialAccount(
  db: Db, userId: string, provider: Exclude<AuthProviderId, "credentials">, accountId: string,
): Promise<"linked" | "conflict" | "denied"> {
  await lockIdentity(db, provider, accountId);
  const owner = await db.query<{ status: UserStatus }>("SELECT status FROM myfp.users WHERE id = $1 FOR UPDATE", [userId]);
  if (owner.rows[0]?.status !== "active") return "denied";
  const existing = await findUserId(db, provider, accountId);
  if (existing) return existing === userId ? "linked" : "conflict";
  const current = await db.query("SELECT 1 FROM myfp.accounts WHERE user_id = $1 AND provider = $2 LIMIT 1", [userId, provider]);
  if (current.rows.length > 0) return "conflict";
  const inserted = await db.query(
    "INSERT INTO myfp.accounts (provider, provider_account_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING user_id",
    [provider, accountId, userId],
  );
  if (inserted.rows.length === 0) return "conflict";
  await writeAudit(db, { actorUserId: userId, action: "user.link_account", targetType: "user", targetKey: userId, after: { provider } });
  return "linked";
}
