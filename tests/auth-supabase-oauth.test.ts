import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import nextConfig from "../next.config.ts";
import {
  hashSessionCookie, readSupabaseIntent, startSupabaseOAuth, supabaseOAuthConfig, supabaseOAuthIdentity, supabaseProviderEnabled,
} from "../src/lib/auth-core/supabase-oauth.ts";
import { naverBridge } from "../src/lib/auth-core/supabase-naver.ts";
import { attachSocialAccount, provisionUser } from "../src/lib/db/queries/provision.ts";
import { fakeDb } from "./fake-db.ts";

const env = {
  SUPABASE_AUTH_URL: "https://auth.example.test",
  SUPABASE_AUTH_PUBLISHABLE_KEY: "sb_publishable_fixture",
  AUTH_URL: "https://myfp.example.test",
  AUTH_SECRET: "fixture-secret",
};
const config = supabaseOAuthConfig(env)!;
const viewerId = "10000000-0000-0000-0000-000000000001";
const otherId = "10000000-0000-0000-0000-000000000002";
const approvalCode = "10000000-0000-0000-0000-000000000003";

test("Supabase 환경은 올바른 origin과 공개 키가 필요하다", () => {
  assert.equal(supabaseOAuthConfig({}), null);
  assert.equal(supabaseOAuthConfig({ ...env, SUPABASE_AUTH_PUBLISHABLE_KEY: "sb_secret_fixture" }), null);
  assert.equal(supabaseOAuthConfig({ ...env, SUPABASE_AUTH_URL: "https://auth.example.test/override" }), null);
  assert.equal(supabaseOAuthConfig({ ...env, AUTH_URL: "http://auth.example.test" }), null);
  assert.equal(supabaseOAuthConfig({ ...env, AUTH_URL: "http://localhost:3330" })?.siteOrigin, "http://localhost:3330");
  assert.equal(supabaseProviderEnabled(config, "naver"), false);
});

test("네이버 로그인은 준비된 공급자에서만 시작하고 shopit 연결 주소를 유지한다", () => {
  const naverEnv = {
    ...env,
    SUPABASE_NAVER_PROVIDER: "custom:myfp-naver",
    NAVER_OAUTH_CLIENT_ID: "fixture-id",
    NAVER_OAUTH_CLIENT_SECRET: "fixture-secret",
    NAVER_OAUTH_BRIDGE_SECRET: Buffer.alloc(32, 2).toString("base64url"),
  };
  const returnTo = `/app/purchases/connect?device=abcdefghijklmnopabcdefghijklmnop.${viewerId}`;
  for (const key of ["SUPABASE_NAVER_PROVIDER", "NAVER_OAUTH_CLIENT_ID", "NAVER_OAUTH_CLIENT_SECRET", "NAVER_OAUTH_BRIDGE_SECRET"]) {
    const partial = supabaseOAuthConfig({ ...naverEnv, [key]: undefined })!;
    assert.equal(supabaseProviderEnabled(partial, "naver"), false);
    assert.throws(() => startSupabaseOAuth(partial, "naver", returnTo, null));
  }
  const ready = supabaseOAuthConfig(naverEnv)!;
  const flow = startSupabaseOAuth(ready, "naver", returnTo, null);
  assert.equal(flow.url.searchParams.get("provider"), "custom:myfp-naver");
  assert.equal(readSupabaseIntent(flow.cookie, ready)?.returnTo, returnTo);
});

test("Supabase와 네이버로 보내는 폼은 로그인 및 계정 설정 페이지에만 허용한다", async (t) => {
  const settings = {
    ...env,
    SUPABASE_NAVER_PROVIDER: "custom:myfp-naver",
    NAVER_OAUTH_CLIENT_ID: "fixture-id",
    NAVER_OAUTH_CLIENT_SECRET: "fixture-secret",
    NAVER_OAUTH_BRIDGE_SECRET: Buffer.alloc(32, 2).toString("base64url"),
  };
  const previous = new Map(Object.keys(settings).map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  Object.assign(process.env, settings);
  const headers = async () => {
    const rules = await nextConfig.headers?.();
    assert.ok(rules);
    return rules.flatMap(({ source, headers }) => headers
      .filter(({ key, value }) => key === "Content-Security-Policy" && value.includes(env.SUPABASE_AUTH_URL))
      .map(({ value }) => ({ source, value })));
  };
  const both = await headers();
  assert.deepEqual(both.map(({ source }) => source), ["/login", "/app/settings"]);
  for (const { value } of both) {
    assert.ok(value.split("; ").find((directive) => directive.startsWith("form-action "))?.includes(" https://nid.naver.com"));
    assert.match(value, /connect-src 'self';/);
  }
  delete process.env.NAVER_OAUTH_BRIDGE_SECRET;
  const supabaseOnly = await headers();
  assert.equal(supabaseOnly.length, 2);
  for (const { value } of supabaseOnly) assert.ok(!value.includes("https://nid.naver.com"));
  delete process.env.SUPABASE_AUTH_URL;
  assert.deepEqual(await headers(), []);
});

test("요청의 PKCE verifier와 목적지는 서명하고 만료·변조된 의도 쿠키는 버린다", () => {
  const sessionHash = hashSessionCookie([{ name: "session", value: "opaque" }], "session")!;
  const now = 2000;
  const flow = startSupabaseOAuth(config, "kakao", "//bad.example.test/", { userId: viewerId, sessionHash }, now);
  const parsed = readSupabaseIntent(flow.cookie, config, now)!;
  assert.equal(flow.url.origin, config.authOrigin);
  assert.equal(flow.url.searchParams.get("redirect_to"), `${config.siteOrigin}/api/auth/supabase/callback`);
  assert.equal(flow.url.searchParams.get("code_challenge_method"), "s256");
  assert.equal(flow.url.searchParams.get("code_challenge"), createHash("sha256").update(parsed.verifier).digest("base64url"));
  assert.equal(flow.url.searchParams.get("scopes"), "profile_nickname,profile_image");
  assert.equal(parsed.returnTo, "/app");
  assert.deepEqual(parsed.link, { userId: viewerId, sessionHash });
  assert.equal(readSupabaseIntent(flow.cookie.replace(/.$/, (tail) => tail === "A" ? "B" : "A"), config, now), null);
  assert.equal(readSupabaseIntent(flow.cookie, { ...config, secret: "other-fixture" }, now), null);
  assert.equal(readSupabaseIntent(flow.cookie, config, parsed.expires), null);
});

test("로그인 수단 연결은 순서와 무관하게 기존 세션 쿠키 조각에 묶인다", () => {
  const parts = [{ name: "session.1", value: "b" }, { name: "session.0", value: "a" }];
  const hash = hashSessionCookie(parts, "session");
  assert.ok(hash);
  assert.equal(hashSessionCookie([...parts.toReversed(), { name: "unrelated", value: "u" }], "session"), hash);
  assert.notEqual(hashSessionCookie([{ ...parts[0], value: "c" }, parts[1]], "session"), hash);
  assert.equal(hashSessionCookie([], "session"), null);
});

test("신원은 새 코드의 공급자 토큰으로 확인하고 Supabase 통합 사용자 메타데이터를 무시한다", async () => {
  const setup = startSupabaseOAuth(config, "google", "/app/purchases", null);
  const intent = readSupabaseIntent(setup.cookie, config)!;
  const calls: string[] = [];
  let hostedDomain: string | undefined = "example.com";
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith(config.authOrigin)) {
      assert.equal(new Headers(init?.headers).get("apikey"), env.SUPABASE_AUTH_PUBLISHABLE_KEY);
      assert.deepEqual(JSON.parse(String(init?.body)), { auth_code: approvalCode, code_verifier: intent.verifier });
      return Response.json({ provider_token: "fresh-provider-token", user: { id: otherId, user_metadata: { sub: "different", email: "mismatch@example.com" } } });
    }
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer fresh-provider-token");
    return Response.json({ sub: "provider-subject", name: "  테스트 이름  ", email: "owner@example.com", email_verified: true, hd: hostedDomain });
  };
  assert.equal(await supabaseOAuthIdentity(config, intent, "not-an-auth-code", fetcher), null);
  assert.equal(calls.length, 0);
  assert.deepEqual(await supabaseOAuthIdentity(config, intent, approvalCode, fetcher), {
    provider: "google", accountId: "provider-subject", name: "테스트 이름", email: "owner@example.com", image: null,
  });
  assert.deepEqual(calls, [`${config.authOrigin}/auth/v1/token?grant_type=pkce`, "https://openidconnect.googleapis.com/v1/userinfo"]);
  hostedDomain = undefined;
  assert.deepEqual(await supabaseOAuthIdentity(config, intent, approvalCode, fetcher), {
    provider: "google", accountId: "provider-subject", name: "테스트 이름", email: null, image: null,
  });
});

test("네이버 중계는 클라이언트 인증과 정확한 콜백을 요구하며 프로필 토큰에 이메일을 담지 않는다", async (t) => {
  const previous = new Map<string, string | undefined>();
  const serverEnv = { NAVER_OAUTH_CLIENT_ID: "fixture-id", NAVER_OAUTH_CLIENT_SECRET: "fixture-secret", NAVER_OAUTH_BRIDGE_SECRET: Buffer.alloc(32, 2).toString("base64url") };
  for (const [key, value] of Object.entries(serverEnv)) {
    previous.set(key, process.env[key]);
    process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  assert.equal(supabaseProviderEnabled(supabaseOAuthConfig({ ...env, ...serverEnv, SUPABASE_NAVER_PROVIDER: "custom:myfp-naver" })!, "naver"), true);
  const bridgeUrl = `${config.siteOrigin}/api/auth/supabase/naver`;
  const callback = `${config.authOrigin}/auth/v1/callback`;
  const form = {
    client_id: serverEnv.NAVER_OAUTH_CLIENT_ID, client_secret: serverEnv.NAVER_OAUTH_CLIENT_SECRET,
    grant_type: "authorization_code", code: "fixture", code_verifier: "V".repeat(43), redirect_uri: callback,
  };
  const tokenRequest = (overrides: Partial<typeof form> = {}) => new Request(`${bridgeUrl}?action=token`, { method: "POST", body: new URLSearchParams({ ...form, ...overrides }) });
  const denied = await naverBridge(tokenRequest({ client_secret: "wrong" }), config.authOrigin, async () => assert.fail("인증 실패 후 외부 요청"));
  assert.equal(denied.status, 401);
  const wrongRedirect = await naverBridge(tokenRequest({ redirect_uri: `${config.siteOrigin}/callback` }), config.authOrigin, async () => assert.fail("콜백 검증 실패 후 외부 요청"));
  assert.equal(wrongRedirect.status, 400);

  const fetcher: typeof fetch = async (input, init) => {
    if (String(input) === "https://nid.naver.com/oauth2/token") {
      assert.equal(new URLSearchParams(String(init?.body)).get("code_verifier"), form.code_verifier);
      return Response.json({ access_token: "upstream-token" });
    }
    assert.equal(String(input), "https://openapi.naver.com/v1/nid/me");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer upstream-token");
    return Response.json({ resultcode: "00", response: { id: "naver-subject", nickname: "이름", email: "private@example.com" } });
  };
  const response = await naverBridge(tokenRequest(), config.authOrigin, fetcher);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const { access_token: profileToken } = await response.json() as { access_token: string };
  assert.notEqual(profileToken, "upstream-token");
  const profileRequest = (token: string) => new Request(`${bridgeUrl}?action=userinfo`, { headers: { Authorization: `Bearer ${token}` } });
  assert.deepEqual(await (await naverBridge(profileRequest(profileToken), config.authOrigin)).json(), { sub: "naver-subject", preferred_username: "이름" });
  assert.equal((await naverBridge(profileRequest(profileToken), "https://other.example.test")).status, 401);
});

test("계정 연결은 기존 소유자를 바꾸지 않고 활성 세션의 UUID에만 연결한다", async () => {
  const mock = (status: string, existing?: string) => fakeDb((query) => {
    if (query.text.startsWith("SELECT status")) return { rows: [{ status }] };
    if (query.text.startsWith("SELECT user_id")) return { rows: existing ? [{ id: existing }] : [] };
    if (query.text.startsWith("INSERT INTO myfp.accounts")) return { rows: [{ user_id: viewerId }] };
    return { rows: [] };
  });
  const allowed = mock("active");
  assert.equal(await attachSocialAccount(allowed.db, viewerId, "naver", "subject"), "linked");
  assert.deepEqual(allowed.calls.find(({ text }) => text.startsWith("INSERT INTO myfp.accounts"))?.params, ["naver", "subject", viewerId]);
  for (const [testDb, decision] of [[mock("pending"), "denied"], [mock("active", otherId), "conflict"], [mock("active", viewerId), "linked"]] as const) {
    assert.equal(await attachSocialAccount(testDb.db, viewerId, "naver", "subject"), decision);
    assert.equal(testDb.calls.some(({ text }) => text.startsWith("INSERT INTO myfp.accounts")), false);
  }
});

test("Supabase 신규 로그인은 같은 이메일의 기존 계정에 암묵적으로 연결되지 않는다", async () => {
  const existing = fakeDb((query) => {
    if (query.text.includes("lower(email)")) return { rows: [{ id: otherId, status: "active", role: "member" }] };
    return { rows: [] };
  });
  const outcome = await provisionUser(existing.db, { provider: "google", accountId: "new-subject", email: "owner@example.com", name: null, image: null, adminEmailsRaw: undefined, allowEmailLink: false });
  assert.deepEqual(outcome, { allowed: false, reason: "account_conflict" });
  assert.equal(existing.calls.some(({ text }) => text.includes("INSERT")), false);
});
