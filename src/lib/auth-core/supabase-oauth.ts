import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { safeCallbackPath } from "./callback-url.ts";
import { googleProfileToUser } from "./google-profile.ts";
import { naverBridgeConfig, readNaverProfileToken } from "./supabase-naver.ts";
import { SESSION_COOKIE } from "./cookie.ts";
import { isUuid } from "../db/types.ts";

export const SUPABASE_PROVIDERS = ["google", "kakao", "naver"] as const;
export type SupabaseProvider = (typeof SUPABASE_PROVIDERS)[number];
export const SUPABASE_CALLBACK_PATH = "/api/auth/supabase/callback";
export const SUPABASE_INTENT_AGE = 10 * 60;
export const SUPABASE_INTENT_COOKIE = {
  name: SESSION_COOKIE.options.secure ? "__Host-myfp.supabase-oauth" : "myfp.supabase-oauth",
  options: { ...SESSION_COOKIE.options, maxAge: SUPABASE_INTENT_AGE },
};

interface OAuthConfig {
  authOrigin: string;
  siteOrigin: string;
  publishableKey: string;
  secret: string;
  naverProvider: string | undefined;
}

interface LinkTarget {
  userId: string;
  sessionHash: string;
}

interface Intent {
  provider: SupabaseProvider;
  verifier: string;
  returnTo: string;
  link: LinkTarget | null;
  expires: number;
}

export interface SocialIdentity {
  provider: SupabaseProvider;
  accountId: string;
  email: string | null;
  name: string | null;
  image: string | null;
}

export function isSupabaseProvider(value: unknown): value is SupabaseProvider {
  return typeof value === "string" && (SUPABASE_PROVIDERS as readonly string[]).includes(value);
}

function origin(value: string | undefined, localHttp = false): string | null {
  try {
    const url = new URL(value?.trim() ?? "");
    const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(localHttp && local)) return null;
    return url.href === `${url.origin}/` ? url.origin : null;
  } catch {
    return null;
  }
}

function isPublishableKey(value: string): boolean {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return true;
  const [header, body, signature, extra] = value.split(".");
  if (!header || !body || !signature || extra !== undefined) return false;
  try {
    // 레거시 anon JWT 키의 형식을 판별한다. 실제 서명·권한은 Supabase가 확인한다.
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8"))?.role === "anon";
  } catch {
    return false;
  }
}

export function supabaseOAuthConfig(env: Record<string, string | undefined> = process.env): OAuthConfig | null {
  const authOrigin = origin(env.SUPABASE_AUTH_URL, true);
  const siteOrigin = origin(env.AUTH_URL, true);
  const publishableKey = env.SUPABASE_AUTH_PUBLISHABLE_KEY?.trim();
  const secret = env.AUTH_SECRET?.trim();
  const naver = env.SUPABASE_NAVER_PROVIDER?.trim();
  if (!authOrigin || !siteOrigin || !publishableKey || !secret || !isPublishableKey(publishableKey)) return null;
  const naverProvider = naver && /^custom:[a-z0-9][a-z0-9_-]{0,59}$/.test(naver) && naverBridgeConfig(authOrigin, env) ? naver : undefined;
  return { authOrigin, siteOrigin, publishableKey, secret, naverProvider };
}

export function supabaseProviderEnabled(config: OAuthConfig, provider: SupabaseProvider): boolean {
  return provider !== "naver" || Boolean(config.naverProvider);
}

const encodedDigest = /^[A-Za-z0-9_-]{43}$/;
const jwtPart = /^[A-Za-z0-9_-]+$/;

function proof(payload: string, secret: string): string {
  return createHmac("sha256", secret).update("myfp:supabase-oauth:intent:").update(payload).digest("base64url");
}

export function startSupabaseOAuth(config: OAuthConfig, provider: SupabaseProvider, returnTo: string, link: LinkTarget | null, now = Date.now()) {
  if (!supabaseProviderEnabled(config, provider)) throw new Error("Provider unavailable");
  const intent: Intent = {
    provider, verifier: randomBytes(32).toString("base64url"), returnTo: safeCallbackPath(returnTo), link, expires: now + SUPABASE_INTENT_AGE * 1000,
  };
  const payload = Buffer.from(JSON.stringify(intent)).toString("base64url");
  const url = new URL("/auth/v1/authorize", config.authOrigin);
  url.searchParams.set("provider", provider === "naver" ? config.naverProvider ?? "" : provider);
  url.searchParams.set("redirect_to", `${config.siteOrigin}${SUPABASE_CALLBACK_PATH}`);
  url.searchParams.set("code_challenge", createHash("sha256").update(intent.verifier).digest("base64url"));
  url.searchParams.set("code_challenge_method", "s256");
  if (provider === "kakao") url.searchParams.set("scopes", "profile_nickname,profile_image");
  if (provider === "google") url.searchParams.set("prompt", "select_account");
  return { url, cookie: `${payload}.${proof(payload, config.secret)}` };
}

export function readSupabaseIntent(cookie: unknown, config: OAuthConfig, now = Date.now()): Intent | null {
  if (typeof cookie !== "string" || cookie.length > 2048) return null;
  const [payload = "", signature = "", extra] = cookie.split(".");
  if (extra !== undefined || !jwtPart.test(payload) || !encodedDigest.test(signature)) return null;
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(proof(payload, config.secret)))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<Intent>;
    if (!isSupabaseProvider(parsed.provider) || !supabaseProviderEnabled(config, parsed.provider)) return null;
    if (typeof parsed.verifier !== "string" || !encodedDigest.test(parsed.verifier) || safeCallbackPath(parsed.returnTo, "") !== parsed.returnTo) return null;
    if (typeof parsed.expires !== "number" || !Number.isSafeInteger(parsed.expires) || parsed.expires <= now) return null;
    if (parsed.link !== null && (!parsed.link || !isUuid(parsed.link.userId) || !encodedDigest.test(parsed.link.sessionHash))) return null;
    return parsed as Intent;
  } catch {
    return null;
  }
}

export function hashSessionCookie(cookies: readonly { name: string; value: string }[], sessionName: string): string | null {
  const chunks = cookies.filter(({ name }) => name === sessionName || name.startsWith(`${sessionName}.`)).sort((a, b) => a.name.localeCompare(b.name));
  return chunks.length > 0 ? createHash("sha256").update(JSON.stringify(chunks)).digest("base64url") : null;
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
}

function cleanName(value: unknown): string | null {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 100) || null : null;
}

function cleanImage(value: unknown): string | null {
  return typeof value === "string" && value.startsWith("https://") && value.length <= 500 ? value : null;
}

function accountId(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  return typeof value === "string" && /^[\x21-\x7e]{1,256}$/.test(value) ? value : null;
}

async function fetchJson(url: URL | string, init: RequestInit, fetcher: typeof fetch) {
  const response = await fetcher(url, { ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!response.ok) return null;
  return object(await response.json());
}

export async function supabaseOAuthIdentity(config: OAuthConfig, intent: Intent, code: unknown, fetcher: typeof fetch = fetch): Promise<SocialIdentity | null> {
  if (!isUuid(code)) return null;
  const exchanged = await fetchJson(new URL("/auth/v1/token?grant_type=pkce", config.authOrigin), {
    method: "POST",
    headers: { apikey: config.publishableKey, "Content-Type": "application/json" },
    body: JSON.stringify({ auth_code: code, code_verifier: intent.verifier }),
  }, fetcher);
  const token = exchanged?.provider_token;
  if (!isUuid(object(exchanged?.user).id) || typeof token !== "string" || !/^[\x21-\x7e]{1,4096}$/.test(token)) return null;

  // Supabase 사용자 메타데이터와 통합 계정의 다른 소셜 로그인 수단은 현재 인증 근거로 사용하지 않는다.
  // 이번 PKCE 교환에서 받은 공급자 토큰만 해당 공급자에 검증한다.
  const provider = intent.provider;
  if (provider === "naver") {
    const profile = readNaverProfileToken(token, config.authOrigin);
    return profile ? { provider, accountId: profile.sub, email: null, name: cleanName(profile.preferred_username), image: null } : null;
  }
  const profile = await fetchJson(provider === "google" ? "https://openidconnect.googleapis.com/v1/userinfo" : "https://kapi.kakao.com/v2/user/me", {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  }, fetcher);
  if (!profile) return null;
  if (provider === "google") {
    const id = accountId(profile.sub);
    if (!id) return null;
    const user = googleProfileToUser({ ...profile, sub: id });
    return { provider, accountId: id, email: user.email, name: cleanName(user.name), image: cleanImage(user.image) };
  }
  const id = accountId(profile.id);
  const info = object(object(profile.kakao_account).profile);
  return id ? { provider, accountId: id, email: null, name: cleanName(info.nickname), image: cleanImage(info.profile_image_url) } : null;
}
