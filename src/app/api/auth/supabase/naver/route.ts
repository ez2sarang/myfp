import { naverBridge } from "@/lib/auth-core/supabase-naver";
import { supabaseOAuthConfig } from "@/lib/auth-core/supabase-oauth";

async function handle(request: Request): Promise<Response> {
  const config = supabaseOAuthConfig();
  if (!config?.naverProvider) return Response.json({ error: "provider_unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  return naverBridge(request, config.authOrigin);
}

export const GET = handle;
export const POST = handle;
