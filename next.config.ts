import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";
import { supabaseOAuthConfig } from "./src/lib/auth-core/supabase-oauth.ts";

const isDev = process.env.NODE_ENV === "development";

// 콘텐츠 보안 정책: 외부 스크립트·스타일·글꼴을 쓰지 않는다. Next 의 인라인 부트스트랩 때문에 script/style 에 'unsafe-inline' 이 필요하다
// (nonce 방식은 모든 페이지를 동적으로 만들어야 해서 쓰지 않는다). 개발 모드만 React 디버깅용 'unsafe-eval' 을 허용한다.
// form-action: 로그인 서버 액션이 자바스크립트 없이 실행되면 폼 제출의 리다이렉트로 공급자 로그인 화면에 가므로 그 호스트를 허용한다.
// img-src: Google·Kakao 프로필 사진(https)을 표시한다.
const AUTH_FORM_ACTION = "form-action 'self' https://accounts.google.com https://kauth.kakao.com https://accounts.kakao.com";
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  AUTH_FORM_ACTION,
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // HTTPS 전용 사이트라 브라우저가 항상 HTTPS 로 접속하게 한다 (http 로 접속하는 로컬 개발에서는 브라우저가 무시한다).
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
];

// 공유 보기(/s/<토큰>): 검색 노출 금지, 캐시 금지, 리퍼러로 토큰이 새지 않게 no-referrer. 같은 키는 뒤 규칙이 앞 규칙을 덮어쓴다.
const shareHeaders = [
  { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
  { key: "Cache-Control", value: "no-store, max-age=0" },
  { key: "Referrer-Policy", value: "no-referrer" },
];

// 구매 검색은 다른 사이트에 검색어나 주문 식별자가 붙은 리퍼러를 보내지 않는다.
// strict-origin 은 같은 출처 POST 에서도 CSRF 검증에 필요한 Origin 을 유지한다.
const purchaseHeaders = [{ key: "Referrer-Policy", value: "strict-origin" }];
const purchaseVoiceHeaders = [{
  key: "Permissions-Policy",
  value: "camera=(), microphone=(self), on-device-speech-recognition=(self), geolocation=(), payment=(), usb=()",
}];

// 광고(AdSense): NEXT_PUBLIC_ADSENSE_MODE=serve 이고 client 형식이 맞게 빌드한 경우에만, 가이드 글(/guide/<slug>) 하나에만 CSP 를 넓힌다.
// 기본(off)에서는 규칙을 아예 추가하지 않아 모든 경로가 위 CSP 하나를 그대로 받는다. 판정은 src/lib/ads/config.ts 와 같다(시험으로 고정).
// Google 은 광고 코드의 도메인이 수시로 바뀐다며 도메인 허용 목록을 공개하지 않고 nonce 기반 strict CSP 만 지원한다고 안내한다
// (support.google.com/adsense/answer/16283098). 정적 생성 페이지는 요청마다 nonce 를 줄 수 없어, 그 안내의 지시어 값에서 nonce 만 뺀 형태(https:)로 연다.
// 같은 키는 뒤 규칙이 앞 규칙을 덮어쓰므로 이 규칙은 전체 규칙보다 뒤에 둔다.
function adsServe(): boolean {
  const mode = (process.env.NEXT_PUBLIC_ADSENSE_MODE ?? "").trim();
  return mode === "serve" && /^ca-pub-\d{10,20}$/.test(process.env.NEXT_PUBLIC_ADSENSE_CLIENT ?? "");
}

const AD_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self'",
  "connect-src 'self' https:",
  "frame-src https:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://accounts.google.com https://kauth.kakao.com https://accounts.kakao.com",
  "frame-ancestors 'none'",
].join("; ");

// 사진 인식(OCR) 업로드 화면(/app/import/photo): 전체 CSP 보다 좁게만 바꾼다(https 이미지·blob 워커 없음, 같은 출처 워커만).
// wasm 은 이 문서가 아니라 워커 안에서 돈다. 문서 CSP 는 클라이언트 이동(Link) 뒤에도 같은 탭에 남으므로 여기서는 아무것도 넓히지 않는다.
// 이 화면에는 광고·분석 스크립트가 없다. 같은 키는 뒤 규칙이 앞 규칙을 덮어쓰므로 전체 규칙보다 뒤에 둔다. 다른 경로의 CSP 는 그대로다(시험으로 고정).
const OCR_UPLOAD_PATH = "/app/import/photo";

const OCR_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "worker-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://accounts.google.com https://kauth.kakao.com https://accounts.kakao.com",
  "frame-ancestors 'none'",
].join("; ");

// OCR 워커 진입 파일(Turbopack 이 만드는 turbopack-worker-<해시>.js, /_next/static/chunks/ 또는 /_next/static/immutable/chunks/ 로 서빙) 하나에만
// WebAssembly 컴파일을 연다.
// 브라우저는 전용 워커 안의 wasm 컴파일에 문서가 아니라 워커 스크립트 응답의 CSP 를 적용한다(격리 Chrome 154 로 확인).
// 일반 <script> 로 받은 응답의 CSP 는 무시되므로 이 헤더는 워커로 실행될 때만 효과가 있다. 'unsafe-eval'·'unsafe-inline'·blob 은 열지 않는다.
// 이 진입 파일(아래 두 서빙 경로)이 "업로드 화면 밖 헤더 불변" 원칙의 유일한 예외다. 진입 파일은 Turbopack 의 모든 워커가 함께 쓰므로 이 예외는 모든 워커에 적용된다
// — 빌드 뒤 scripts/check-ocr-worker.mjs 가 산출물 파일명이 이 규칙과 맞는지, 소스에서 워커를 만드는 곳이 OCR 워커 하나뿐인지 확인한다.
// 같은 진입 파일이 빌드 환경에 따라 두 경로 중 하나로 서빙된다: 어댑터가 불변 정적 자산(supportsImmutableAssets, Next 16.3+)을 켜면
// /_next/static/immutable/chunks/…(Vercel 빌드), 아니면 /_next/static/chunks/…(로컬 next build). 두 규칙은 같은 파일 이름·같은 CSP 다.
const OCR_WORKER_FILE = ":file(turbopack-worker-[^/]+\\.js)";
const OCR_WORKER_SOURCES = [`/_next/static/chunks/${OCR_WORKER_FILE}`, `/_next/static/immutable/chunks/${OCR_WORKER_FILE}`];

const OCR_WORKER_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join("; ");

// OCR 모델·사전·wasm(/ocr/*)은 파일명에 SHA-256 앞자리를 넣어 내용이 바뀌면 이름이 바뀐다 → 1년 불변 캐시.
// 로그인이 필요한 경로라 공유 캐시에는 두지 않는다(private). 이 규칙은 응답 상태를 가리지 않으므로, 비로그인 로그인 이동 응답은
// proxy 가 Cache-Control: no-store 로 덮어쓴다(src/proxy.ts).
const ocrAssetHeaders = [{ key: "Cache-Control", value: "private, max-age=31536000, immutable" }];

function ogImagesPresent(): string {
  return ["share", "invite"].filter((name) => existsSync(path.join(process.cwd(), "public", "og", `${name}.png`))).join(",");
}

// 서버 액션의 Origin 허용 호스트: 배포 주소(AUTH_URL)의 호스트. 프록시 뒤에서 요청 호스트가 달라도 이 호스트에서 온 액션은 받는다.
// (Origin 이 없는 요청의 거부는 src/lib/http 의 assertSameOrigin 이 맡는다. Next 자체는 Origin 이 없으면 경고만 하고 실행한다.)
function authHost(): string[] {
  try {
    const host = new URL((process.env.AUTH_URL ?? "").trim()).host;
    return host ? [host] : [];
  } catch {
    return [];
  }
}

function supabaseFormRules() {
  const config = supabaseOAuthConfig();
  // 설정된 출처를 CSP의 한 호스트 항목으로만 삽입한다.
  if (!config || !/^https?:\/\/(?:[a-z0-9.-]+|\[::1\])(?::\d+)?$/.test(config.authOrigin)) return [];
  const naver = config.naverProvider ? " https://nid.naver.com" : "";
  const value = CONTENT_SECURITY_POLICY.replace(AUTH_FORM_ACTION, `${AUTH_FORM_ACTION} ${config.authOrigin}${naver}`);
  const headers = [{ key: "Content-Security-Policy", value }];
  return ["/login", "/app/settings"].map((source) => ({ source, headers }));
}

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // 광고 켜짐 여부를 빌드 상수로 고정한다. off 빌드에서는 광고 단위(클라이언트) 코드를 불러오는 분기가 죽은 코드가 되어 번들에서 빠진다(src/components/ads/ad-slot.tsx).
  // 링크 미리보기 이미지(public/og/<이름>.png)가 있는 것만 로그인 메타데이터에 넣는다(없으면 이미지 없이 동작). 규약: 1200×630·200KB 이하(시험).
  env: { MYFP_ADS_SERVE_BUILD: adsServe() ? "1" : "0", MYFP_OG_IMAGES: ogImagesPresent() },
  experimental: { serverActions: { allowedOrigins: authHost() } },
  // 이미지 최적화 API 를 쓰지 않는다 (래스터 이미지가 없고, 해당 API 의 알려진 취약점 노출면을 없앤다).
  images: { unoptimized: true },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      ...supabaseFormRules(),
      { source: "/s/:path*", headers: shareHeaders },
      // 그룹 초대(/join/<토큰>)도 주소에 토큰이 있으므로 공유 보기와 같은 헤더(검색 제외·캐시 금지·리퍼러 없음)
      { source: "/join/:path*", headers: shareHeaders },
      { source: "/app/purchases/:path*", headers: purchaseHeaders },
      { source: "/app/purchases", headers: purchaseVoiceHeaders },
      { source: "/app/purchases/discover", headers: purchaseVoiceHeaders },
      ...(adsServe() ? [{ source: "/guide/:slug", headers: [{ key: "Content-Security-Policy", value: AD_CONTENT_SECURITY_POLICY }] }] : []),
      { source: OCR_UPLOAD_PATH, headers: [{ key: "Content-Security-Policy", value: OCR_CONTENT_SECURITY_POLICY }] },
      { source: "/ocr/:path*", headers: ocrAssetHeaders },
      ...OCR_WORKER_SOURCES.map((source) => ({ source, headers: [{ key: "Content-Security-Policy", value: OCR_WORKER_CONTENT_SECURITY_POLICY }] })),
    ];
  },
};

export default nextConfig;
