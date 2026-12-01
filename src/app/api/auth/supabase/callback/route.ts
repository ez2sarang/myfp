import { cookies } from "next/headers";
import { signIn } from "@/lib/auth";
import { buildLoginErrorUrl } from "@/lib/auth-core/callback-url";
import { SESSION_COOKIE } from "@/lib/auth-core/cookie";
import { hashSessionCookie, readSupabaseIntent, SUPABASE_INTENT_COOKIE, supabaseOAuthConfig, supabaseOAuthIdentity } from "@/lib/auth-core/supabase-oauth";
import { withTransaction } from "@/lib/db/pool";
import { attachSocialAccount } from "@/lib/db/queries/provision";
import { isUuid } from "@/lib/db/types";
import { getViewer } from "@/lib/session";

function go(location: string): Response {
  return new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

export async function GET(request: Request): Promise<Response> {
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
  const config = supabaseOAuthConfig();
  if (!config) return go(buildLoginErrorUrl("Configuration"));
  const store = await cookies();
  const original = store.get(SUPABASE_INTENT_COOKIE.name)?.value;
  const intent = readSupabaseIntent(original, config);
  if (!original || !intent) return go(buildLoginErrorUrl("Verification"));
  store.set(SUPABASE_INTENT_COOKIE.name, "", { ...SUPABASE_INTENT_COOKIE.options, maxAge: 0 });
  const params = new URL(request.url).searchParams;
  const code = params.get("code");
  if (intent.link) {
    const { userId, sessionHash } = intent.link;
    try {
      const viewer = await getViewer();
      if (viewer?.status !== "active" || viewer.id !== userId || sessionHash !== hashSessionCookie(store.getAll(), SESSION_COOKIE.name)) {
        return go("/app/settings?connection=failed");
      }
      const identity = await supabaseOAuthIdentity(config, intent, code);
      if (!identity) return go("/app/settings?connection=failed");
      const result = await withTransaction((tx) => attachSocialAccount(tx, viewer.id, identity.provider, identity.accountId));
      return go(`/app/settings?connection=${result === "denied" ? "failed" : result}`);
    } catch {
      return go("/app/settings?connection=failed");
    }
  }
  if (!isUuid(code)) return go(buildLoginErrorUrl("OAuthCallbackError", intent.returnTo));
  try {
    await signIn("supabase", { code, intent: original, redirect: false, redirectTo: intent.returnTo });
    return go(intent.returnTo);
  } catch {
    return go(buildLoginErrorUrl("OAuthCallbackError", intent.returnTo));
  }
}
