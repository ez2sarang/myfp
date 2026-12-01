import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { GoogleIcon, KakaoIcon } from "@/components/auth/provider-icons";
import { signInWithCredentials, signInWithProvider } from "@/components/auth/actions";
import { BrandMark } from "@/components/brand-mark";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { safeCallbackPath } from "@/lib/auth-core/callback-url";
import { credentialsEnabled } from "@/lib/auth-core/credentials";
import { loginMetadata, previewKind } from "@/lib/auth-core/login-preview";
import { loginErrorMessage } from "@/lib/auth-core/login-errors";
import { supabaseOAuthConfig } from "@/lib/auth-core/supabase-oauth";
import { getViewer } from "@/lib/session";
import { SITE_NAME, SITE_TAGLINE } from "@/lib/site";

type Params = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined): string => (Array.isArray(v) ? (v[0] ?? "") : (v ?? ""));

// 링크 미리보기: 초대(/join/…)·공유(/s/…) 링크를 비로그인으로 열면 이 화면으로 오므로, callbackUrl 의 종류만 보고 일반 문구를 고른다
// (토큰·주소는 메타데이터에 넣지 않는다 — src/lib/auth-core/login-preview.ts). 검색 노출은 계속 막는다(noindex).
export async function generateMetadata({ searchParams }: { searchParams: Params }): Promise<Metadata> {
  const sp = await searchParams;
  return loginMetadata(previewKind(first(sp.callbackUrl)));
}

export default async function LoginPage({ searchParams }: { searchParams: Params }) {
  const sp = await searchParams;
  const callbackUrl = safeCallbackPath(first(sp.callbackUrl));
  const error = loginErrorMessage(first(sp.error) || null);

  // 이미 로그인한 사용자는 요청한 페이지로 이동한다. DB를 읽지 못하면 로그인 화면을 보여 준다.
  const signedIn = await getViewer()
    .then((v) => v !== null)
    .catch(() => false);
  if (signedIn) redirect(callbackUrl);

  const showCredentials = credentialsEnabled({
    enabled: process.env.AUTH_ENABLE_CREDENTIALS,
    adminEmails: process.env.ADMIN_EMAILS,
    passwordHash: process.env.ADMIN_BOOTSTRAP_PASSWORD_HASH,
  });
  const supabaseOAuth = supabaseOAuthConfig();
  const naverAvailable = Boolean(supabaseOAuth?.naverProvider);
  const directGoogle = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
  const directKakao = Boolean(process.env.KAKAO_CLIENT_ID && process.env.KAKAO_CLIENT_SECRET);

  return (
    <main id="main" className="relative isolate flex min-h-dvh items-center justify-center overflow-hidden px-5 py-12">
      <div aria-hidden="true" className="bg-grid pointer-events-none absolute inset-0 -z-10" />
      <div aria-hidden="true" className="bg-glow pointer-events-none absolute inset-0 -z-10" />
      <div className="flex w-full max-w-md flex-col gap-6 rounded-xl border border-line bg-surface/90 p-6 shadow-float backdrop-blur sm:p-8">
      <div className="flex flex-col items-center gap-3 text-center">
        <Link href="/" aria-label={`${SITE_NAME} 소개로 돌아가기`} className="rounded-lg">
          <BrandMark className="size-12" />
        </Link>
        <h1 className="mt-2 text-[1.85rem] tracking-[-0.03em]">로그인</h1>
        <p className="text-sm text-muted">{SITE_TAGLINE}</p>
      </div>

      {error ? (
        <p role="alert" className="rounded-md border border-danger bg-negative-bg px-4 py-3 text-sm text-danger">
          {error}
        </p>
      ) : null}

      <div className="flex flex-col gap-3">
        <form action={signInWithProvider}>
          <input type="hidden" name="provider" value="google" />
          <input type="hidden" name="callbackUrl" value={callbackUrl} />
          <button
            type="submit"
            className="flex min-h-12 w-full items-center justify-center gap-3 rounded-md border border-[#747775] bg-white px-4 text-base font-semibold text-[#1f1f1f] shadow-card transition-colors hover:bg-[#f2f2f2]"
          >
            <GoogleIcon />
            Google로 계속하기
          </button>
        </form>
        <form action={signInWithProvider}>
          <input type="hidden" name="provider" value="kakao" />
          <input type="hidden" name="callbackUrl" value={callbackUrl} />
          <button
            type="submit"
            className="flex min-h-12 w-full items-center justify-center gap-3 rounded-md bg-[#FEE500] px-4 text-base font-semibold text-[#191919] shadow-card transition-colors hover:brightness-95"
          >
            <KakaoIcon />
            카카오로 계속하기
          </button>
        </form>
        <form action={naverAvailable ? signInWithProvider : undefined}>
          {naverAvailable ? (
            <>
              <input type="hidden" name="provider" value="naver" />
              <input type="hidden" name="callbackUrl" value={callbackUrl} />
            </>
          ) : null}
          <button
            type={naverAvailable ? "submit" : "button"}
            disabled={!naverAvailable}
            className="flex min-h-12 w-full items-center justify-center gap-3 rounded-md bg-[#03A94D] px-4 text-base font-semibold text-[#071D11] shadow-card transition-colors enabled:hover:brightness-95 disabled:cursor-not-allowed disabled:border disabled:border-line disabled:bg-surface-2 disabled:text-muted disabled:shadow-none"
          >
            <span aria-hidden="true" className="text-lg font-black">N</span>
            네이버 로그인
            {!naverAvailable ? <span className="text-xs font-medium">준비 중</span> : null}
          </button>
        </form>
      </div>

      {supabaseOAuth && (directGoogle || directKakao) ? (
        <details className="rounded-md border border-line bg-surface-2 px-4 py-3">
          <summary className="cursor-pointer text-sm font-semibold">기존 계정 로그인</summary>
          <div className="mt-3 flex flex-wrap gap-2">
            {([["google", "Google", directGoogle], ["kakao", "카카오", directKakao]] as const).map(([provider, label, enabled]) => enabled ? (
              <form key={provider} action={signInWithProvider}>
                <input type="hidden" name="provider" value={provider} />
                <input type="hidden" name="legacy" value="1" />
                <input type="hidden" name="callbackUrl" value={callbackUrl} />
                <Button type="submit" variant="secondary">{label}</Button>
              </form>
            ) : null)}
          </div>
        </details>
      ) : null}

      {showCredentials ? (
        <details className="rounded-md border border-line bg-surface-2 px-4 py-3">
          <summary className="cursor-pointer text-sm font-semibold">관리자 로그인</summary>
          <form action={signInWithCredentials} className="mt-4 flex flex-col gap-3">
            <input type="hidden" name="callbackUrl" value={callbackUrl} />
            <div className="flex flex-col gap-1">
              <label htmlFor="admin-email" className="text-sm font-medium">
                이메일
              </label>
              <Input id="admin-email" name="email" type="email" autoComplete="username" required maxLength={254} />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="admin-password" className="text-sm font-medium">
                비밀번호
              </label>
              <Input id="admin-password" name="password" type="password" autoComplete="current-password" required maxLength={1024} />
            </div>
            <Button type="submit" variant="primary">
              로그인
            </Button>
            <p className="text-xs text-muted">비상용 로그인입니다. 실패가 반복되면 일정 시간 로그인이 제한됩니다.</p>
          </form>
        </details>
      ) : null}

      <p role="note" className="border-t border-line pt-5 text-center text-xs leading-relaxed text-muted">
        처음 로그인하면 바로 가입되어 내 고정지출·자산을 관리할 수 있습니다. 계속하면{" "}
        <Link href="/terms" className="underline underline-offset-2">
          이용약관
        </Link>
        과{" "}
        <Link href="/privacy" className="underline underline-offset-2">
          개인정보 처리방침
        </Link>
        에 동의하는 것으로 봅니다.
      </p>
      </div>
    </main>
  );
}
