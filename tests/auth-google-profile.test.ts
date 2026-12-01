// Google 프로필 변환의 이메일 검증 게이트 시험 (검증 지적 B1).
// 검증되지 않은 이메일은 ADMIN_EMAILS 와 일치해도 관리자 승격에 쓰이면 안 된다. 게이트는 auth-core 의 순수 함수에 있고,
// auth.ts 가 그 함수를 Google 공급자의 profile 변환으로 실제 연결했는지는 소스 계약으로 확인한다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isBootstrapAdmin, normalizeEmail } from "../src/lib/auth-core/admin-emails.ts";
import { googleProfileToUser, type GoogleProfileLike } from "../src/lib/auth-core/google-profile.ts";
import { decideProvision, type ProvisionInput } from "../src/lib/auth-core/provision.ts";
import { readCode } from "./source-contract-helpers.ts";

const ADMINS = "boss@example.com";

function profile(overrides: Partial<GoogleProfileLike> = {}): GoogleProfileLike {
  return { sub: "g-123", name: "홍길동", email: "boss@example.com", email_verified: true, hd: "example.com", picture: "https://example.com/p.png", ...overrides };
}

/** auth.ts 의 signIn 콜백과 같은 경로: profile 변환 → 이메일 정규화 → 가입 판정. */
function provisionFor(raw: GoogleProfileLike, context: Partial<ProvisionInput> = {}) {
  const user = googleProfileToUser(raw);
  return decideProvision({
    provider: "google",
    accountId: user.id,
    email: normalizeEmail(user.email),
    linked: null,
    emailMatch: null,
    adminEmailsRaw: ADMINS,
    signupMode: "open",
    capacityFull: false,
    ...context,
  });
}

test("검증된 Google Workspace 주소와 호스팅 도메인을 정규화한다", () => {
  const user = googleProfileToUser(profile({ email: "  Boss@Example.COM ", hd: " EXAMPLE.COM " }));
  assert.equal(user.email, "boss@example.com");
  assert.equal(user.id, "g-123");
  assert.equal(user.name, "홍길동");
  assert.equal(user.image, "https://example.com/p.png");
});

test("검증된 Gmail 주소는 별도의 호스팅 도메인 없이 사용할 수 있다", () => {
  const email = `boss@${"gmail.com"}`;
  assert.equal(googleProfileToUser(profile({ email, hd: undefined })).email, email);
  assert.equal(googleProfileToUser(profile({ email, hd: undefined, email_verified: false })).email, null);
});

test("email_verified 가 false, 누락, null, 문자열, 숫자이면 이메일은 null (boolean true 만 검증으로 인정)", () => {
  for (const value of [false, undefined, null, "true", "TRUE", "false", 1, 0, {}, []]) {
    const user = googleProfileToUser(profile({ email_verified: value }));
    assert.equal(user.email, null, `email_verified=${JSON.stringify(value)}`);
  }
  const missing = profile();
  delete missing.email_verified;
  assert.equal(googleProfileToUser(missing).email, null, "필드 자체가 없음");
});

test("검증된 이메일이어도 형식이 이상하거나 비어 있으면 null", () => {
  for (const email of [undefined, null, "", "   ", "no-at-sign", "a@b@c", 42]) {
    assert.equal(googleProfileToUser(profile({ email })).email, null, `email=${JSON.stringify(email)}`);
  }
});

test("미검증 이메일이 ADMIN_EMAILS 와 일치해도 관리자로 승격되지 않는다 (일반 회원으로 가입)", () => {
  for (const value of [false, undefined, "true"]) {
    const decision = provisionFor(profile({ email_verified: value }));
    assert.ok(!decision.deny);
    assert.equal(decision.ensureAdmin, false, `email_verified=${JSON.stringify(value)}`);
    assert.equal(decision.status, "active");
    assert.equal(decision.reason, "open");
    assert.equal(isBootstrapAdmin({ email: googleProfileToUser(profile({ email_verified: value })).email, provider: "google", adminEmailsRaw: ADMINS }), false);
  }
});

test("검증된 Google Workspace 이메일이 ADMIN_EMAILS 와 일치하면 관리자 후보", () => {
  for (const email of ["boss@example.com", "BOSS@Example.com", "  boss@example.com  "]) {
    const decision = provisionFor(profile({ email }));
    assert.ok(!decision.deny);
    assert.equal(decision.ensureAdmin, true, email);
  }
});

test("호스팅 도메인이 없거나 다르면 검증 이메일만으로 관리자 지정이나 계정 연결을 할 수 없다", () => {
  for (const hd of [undefined, null, "", " ", true, "other.example.com", "example.com.invalid"]) {
    const raw = profile({ hd });
    assert.equal(googleProfileToUser(raw).email, null);
    const outcome = provisionFor(raw, { emailMatch: { role: "admin", status: "active" } });
    assert.deepEqual(outcome, { deny: false, action: "create", status: "active", ensureAdmin: false, reason: "open" });
  }
  const gmailLookalike = `boss@${"gmail.com.example.com"}`;
  assert.equal(googleProfileToUser(profile({ email: gmailLookalike, hd: undefined })).email, null);
});

test("이전에 연결된 Google 사용자는 이메일이 없어도 같은 공급자 ID로 로그인한다", () => {
  const outcome = provisionFor(profile({ hd: undefined }), { linked: { role: "member", status: "active" } });
  assert.deepEqual(outcome, { deny: false, action: "login", status: "active", ensureAdmin: false });
});

test("auth.ts 의 Google 공급자는 profile 변환에 googleProfileToUser 를 쓴다 (게이트를 우회하는 인라인 변환 금지)", () => {
  const code = readCode("src/lib/auth.ts");
  assert.match(code, /import \{ googleProfileToUser \} from "@\/lib\/auth-core\/google-profile"/);
  assert.match(code, /Google\(\{[\s\S]*?profile\(profile\)\s*\{\s*return googleProfileToUser\(profile\);?\s*\}[\s\S]*?\}\),\s*Kakao/);
  assert.doesNotMatch(code, /profile\.email\b/, "auth.ts 가 profile.email 을 직접 읽으면 검증 게이트를 거치지 않는다");
});
