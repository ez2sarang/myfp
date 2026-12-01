import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";

interface Config {
  callback: string;
  clientId: string;
  clientSecret: string;
  key: Buffer;
}

interface Profile {
  sub: string;
  preferred_username?: string;
}

const LIFETIME = 90;
const MAX_BODY = 8192;
const JSON_HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const NAVER_TOKEN = "https://nid.naver.com/oauth2/token";
const NAVER_PROFILE = "https://openapi.naver.com/v1/nid/me";
const SUBJECT = /^[\x21-\x7e]{1,256}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

export function naverBridgeConfig(authOrigin: string, env: Record<string, string | undefined> = process.env): Config | null {
  const clientId = env.NAVER_OAUTH_CLIENT_ID?.trim();
  const clientSecret = env.NAVER_OAUTH_CLIENT_SECRET?.trim();
  const bridgeSecret = env.NAVER_OAUTH_BRIDGE_SECRET?.trim();
  if (!clientId || !clientSecret || !bridgeSecret || !/^[A-Za-z0-9_-]{43}$/.test(bridgeSecret)) return null;
  const key = Buffer.from(bridgeSecret, "base64url");
  if (key.toString("base64url") !== bridgeSecret) return null;
  return { callback: `${authOrigin}/auth/v1/callback`, clientId, clientSecret, key };
}

function encodeProfile(config: Config, profile: Profile): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", config.key, nonce);
  cipher.setAAD(Buffer.from(config.callback));
  const message = JSON.stringify({ profile, expires: Date.now() + LIFETIME * 1000 });
  const encrypted = Buffer.concat([cipher.update(message, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString("base64url");
}

export function readNaverProfileToken(token: string, authOrigin: string): Profile | null {
  const config = naverBridgeConfig(authOrigin);
  if (!config || !/^[A-Za-z0-9_-]{38,2048}$/.test(token)) return null;
  try {
    const bytes = Buffer.from(token, "base64url");
    if (bytes.toString("base64url") !== token) return null;
    const cipher = createDecipheriv("aes-256-gcm", config.key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(config.callback));
    cipher.setAuthTag(bytes.subarray(12, 28));
    const plain = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
    const { profile, expires } = JSON.parse(plain.toString("utf8")) as { profile: Profile; expires: number };
    if (expires <= Date.now() || !SUBJECT.test(profile?.sub ?? "")) return null;
    return profile;
  } catch {
    return null;
  }
}

function json(body: object, status = 200) {
  return Response.json(body, { status, headers: JSON_HEADERS });
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function validClient(request: Request, form: URLSearchParams, config: Config): boolean {
  const header = request.headers.get("authorization");
  let clientId = form.get("client_id") ?? "";
  let clientSecret = form.get("client_secret") ?? "";
  if (header !== null) {
    const basic = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(header);
    if (!basic || form.has("client_id") || form.has("client_secret")) return false;
    const escaped = Buffer.from(basic[1], "base64").toString("utf8");
    const separator = escaped.indexOf(":");
    if (separator < 0) return false;
    try {
      const decode = (value: string) => decodeURIComponent(value.replace(/\+/g, " "));
      clientId = decode(escaped.slice(0, separator));
      clientSecret = decode(escaped.slice(separator + 1));
    } catch {
      return false;
    }
  }
  return safeEqual(clientId, config.clientId) && safeEqual(clientSecret, config.clientSecret);
}

async function readForm(request: Request): Promise<URLSearchParams | null> {
  const body = request.body?.getReader();
  if (!body) return null;
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await body.read();
      if (done) return new URLSearchParams(Buffer.concat(parts).toString("utf8"));
      length += value.byteLength;
      if (length > MAX_BODY) {
        await body.cancel();
        return null;
      }
      parts.push(value);
    }
  } finally {
    body.releaseLock();
  }
}

async function exchange(request: Request, config: Config, fetcher: typeof fetch) {
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/x-www-form-urlencoded") {
    return json({ error: "invalid_request" }, 415);
  }
  const form = await readForm(request);
  if (!form) return json({ error: "invalid_request" }, 400);
  if (!validClient(request, form, config)) return json({ error: "invalid_client" }, 401);
  const code = form.get("code") ?? "";
  const verifier = form.get("code_verifier") ?? "";
  if (form.get("grant_type") !== "authorization_code" || form.get("redirect_uri") !== config.callback ||
      !/^[\x21-\x7e]{1,1024}$/.test(code) || !VERIFIER.test(verifier)) return json({ error: "invalid_grant" }, 400);

  const signal = AbortSignal.timeout(8000);
  const tokenResult = await fetcher(NAVER_TOKEN, {
    method: "POST", cache: "no-store", redirect: "error", signal,
    body: new URLSearchParams({
      client_id: config.clientId, client_secret: config.clientSecret, redirect_uri: config.callback,
      grant_type: "authorization_code", code, code_verifier: verifier,
    }),
  });
  if (!tokenResult.ok) return json({ error: "invalid_grant" }, tokenResult.status >= 500 ? 502 : 400);
  const { access_token: token } = await tokenResult.json() as { access_token?: unknown };
  if (typeof token !== "string" || !/^[\x21-\x7e]{1,4096}$/.test(token)) return json({ error: "invalid_grant" }, 400);
  const profileResult = await fetcher(NAVER_PROFILE, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, cache: "no-store", redirect: "error", signal,
  });
  if (!profileResult.ok) return json({ error: "upstream_error" }, 502);
  const { resultcode, response } = await profileResult.json() as { resultcode?: unknown; response?: { id?: unknown; nickname?: unknown } };
  const id = response?.id;
  if (resultcode !== "00" || typeof id !== "string" || !SUBJECT.test(id)) return json({ error: "upstream_error" }, 502);
  const nickname = typeof response?.nickname === "string" ? Array.from(response.nickname.trim()).slice(0, 40).join("") : "";
  const profile: Profile = nickname ? { sub: id, preferred_username: nickname } : { sub: id };
  return json({ access_token: encodeProfile(config, profile), token_type: "Bearer", expires_in: LIFETIME });
}

export async function naverBridge(request: Request, authOrigin: string, fetcher: typeof fetch = fetch): Promise<Response> {
  const config = naverBridgeConfig(authOrigin);
  if (!config) return json({ error: "provider_unavailable" }, 503);
  const action = new URL(request.url).searchParams.get("action");
  try {
    if (action === "token" && request.method === "POST") return await exchange(request, config, fetcher);
    if (action === "userinfo" && request.method === "GET") {
      const bearer = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(request.headers.get("authorization") ?? "");
      const profile = bearer ? readNaverProfileToken(bearer[1], authOrigin) : null;
      return profile ? json(profile) : json({ error: "invalid_token" }, 401);
    }
    return json({ error: "not_found" }, 404);
  } catch {
    return json({ error: "upstream_error" }, 502);
  }
}
