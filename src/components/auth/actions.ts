"use server";

// 로그인·로그아웃 서버 액션. 모든 액션은 assertSameOrigin(Origin 필수, 같은 사이트만)으로 시작한다. 돌아갈 경로는 항상 safeCallbackPath 를 거쳐 같은 사이트의 상대 경로만 쓴다.
import { AuthError } from "next-auth";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { signIn, signOut } from "@/lib/auth";
import { buildLoginErrorUrl, safeCallbackPath } from "@/lib/auth-core/callback-url";
import { SESSION_COOKIE } from "@/lib/auth-core/cookie";
import {
  hashSessionCookie, isSupabaseProvider, startSupabaseOAuth, SUPABASE_INTENT_COOKIE, supabaseOAuthConfig, supabaseProviderEnabled,
} from "@/lib/auth-core/supabase-oauth";
import { assertSameOrigin } from "@/lib/http/assert-same-origin";
import { getViewer } from "@/lib/session";

function text(formData: FormData, key: string, max = 512): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.slice(0, max) : "";
}

export async function signInWithProvider(formData: FormData): Promise<void> {
  await assertSameOrigin();
  const provider = text(formData, "provider", 20);
  const callbackUrl = safeCallbackPath(text(formData, "callbackUrl"));
  const config = supabaseOAuthConfig();
  if (config && formData.get("legacy") !== "1") {
    if (!isSupabaseProvider(provider) || !supabaseProviderEnabled(config, provider) || (await headers()).get("origin") !== config.siteOrigin) {
      redirect(buildLoginErrorUrl("Configuration", callbackUrl));
    }
    const flow = startSupabaseOAuth(config, provider, callbackUrl, null);
    (await cookies()).set(SUPABASE_INTENT_COOKIE.name, flow.cookie, SUPABASE_INTENT_COOKIE.options);
    redirect(flow.url.href);
  }
  if (provider !== "google" && provider !== "kakao") redirect("/login?error=Configuration");
  await signIn(provider, { redirectTo: callbackUrl });
}

export async function connectSocialAccount(formData: FormData): Promise<void> {
  await assertSameOrigin();
  const provider = text(formData, "provider", 20);
  const config = supabaseOAuthConfig();
  if (!config || !isSupabaseProvider(provider) || !supabaseProviderEnabled(config, provider) || (await headers()).get("origin") !== config.siteOrigin) {
    redirect("/app/settings?connection=failed");
  }
  const viewer = await getViewer();
  const store = await cookies();
  const sessionHash = hashSessionCookie(store.getAll(), SESSION_COOKIE.name);
  if (viewer?.status !== "active" || !sessionHash) redirect("/app/settings?connection=failed");
  const flow = startSupabaseOAuth(config, provider, "/app/settings", { userId: viewer.id, sessionHash });
  store.set(SUPABASE_INTENT_COOKIE.name, flow.cookie, SUPABASE_INTENT_COOKIE.options);
  redirect(flow.url.href);
}

export async function signInWithCredentials(formData: FormData): Promise<void> {
  await assertSameOrigin();
  const redirectTo = safeCallbackPath(text(formData, "callbackUrl"));
  try {
    await signIn("credentials", {
      email: text(formData, "email", 254),
      password: text(formData, "password", 1024),
      redirectTo,
    });
  } catch (error) {
    // 인증 실패는 로그인 화면의 한국어 오류로 돌려보낸다. 리다이렉트 신호 등 그 밖의 예외는 그대로 던진다.
    if (error instanceof AuthError) redirect(buildLoginErrorUrl("CredentialsSignin", redirectTo));
    throw error;
  }
}

export async function signOutAction(): Promise<void> {
  await assertSameOrigin();
  await signOut({ redirectTo: "/" });
}
