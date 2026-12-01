// Google 프로필 → Auth.js 사용자 변환 (순수 모듈).
// Gmail 또는 같은 Google Workspace 도메인에서 Google이 검증한 주소만 이메일 연결·관리자 판정에 쓴다.

import { normalizeEmail } from "./admin-emails.ts";

/** Google OIDC 프로필 중 쓰는 필드. 값의 형식은 신뢰하지 않으므로 모두 unknown 으로 받는다. */
export interface GoogleProfileLike {
  sub: string;
  name?: unknown;
  email?: unknown;
  email_verified?: unknown;
  hd?: unknown;
  picture?: unknown;
}

export interface GoogleUser {
  id: string;
  name: string | null;
  email: string | null;
  image: string | null;
}

export function googleProfileToUser(profile: GoogleProfileLike): GoogleUser {
  const email = profile.email_verified === true ? normalizeEmail(profile.email) : null;
  const domain = email?.split("@")[1];
  const hostedDomain = typeof profile.hd === "string" ? profile.hd.trim().toLowerCase() : null;
  const authoritative = domain === "gmail.com" || (hostedDomain !== null && domain === hostedDomain);
  return {
    id: profile.sub,
    name: typeof profile.name === "string" ? profile.name : null,
    email: authoritative ? email : null,
    image: typeof profile.picture === "string" ? profile.picture : null,
  };
}
