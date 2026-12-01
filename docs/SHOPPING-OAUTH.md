# 구매내역용 소셜 로그인 설정

myfp 웹과 확장 프로그램은 같은 myfp 계정을 사용합니다. 웹은 PoE 위키에서 검증한 Supabase OAuth 흐름을 따릅니다. 로그인 결과에서 공급자 고유 ID를 검증하고 myfp 사용자 UUID로 연결합니다. 기존 Google·카카오 계정과 구매내역의 소유자 UUID는 그대로 유지됩니다.

## Supabase Auth

1. 배포 환경에 `AUTH_URL`, `AUTH_SECRET`, `SUPABASE_AUTH_URL`, `SUPABASE_AUTH_PUBLISHABLE_KEY`를 설정합니다. `AUTH_URL`은 myfp 서비스의 HTTPS origin이고 `SUPABASE_AUTH_URL`은 해당 서비스를 맡을 Supabase 프로젝트의 origin입니다. `SUPABASE_AUTH_PUBLISHABLE_KEY`에는 프로젝트 공개 키 또는 레거시 `anon` 키를 넣습니다.
2. Supabase **Authentication → URL Configuration → Redirect URLs**에 `https://<myfp-host>/api/auth/supabase/callback`을 추가합니다. 여러 서비스가 한 프로젝트를 쓸 때에는 기존 Site URL과 나머지 서비스의 등록 주소를 유지합니다.
3. Google과 카카오 콘솔에 공급자 설정 화면에 표시되는 `https://<supabase-host>/auth/v1/callback`을 등록합니다. Supabase Auth에서 각각 활성화하고 Client ID와 Client Secret을 입력합니다. 기존 카카오 사용자의 공급자 ID를 그대로 쓰려면 현재 myfp 로그인에 쓰는 **같은 카카오 애플리케이션**을 설정합니다. 기존 Google·카카오 Auth.js 로그인 자격 증명이 있으면 **기존 계정 로그인**에서 기존 진입점을 사용할 수 있습니다.
4. 카카오가 요청할 프로필 닉네임과 프로필 사진 동의 항목을 확인합니다. 이메일 권한 없이 설정할 때는 Supabase 카카오 설정에서 **Allow users without an email**을 켭니다.

[Supabase 리다이렉트 설정](https://supabase.com/docs/guides/auth/redirect-urls) · [Google 설정](https://supabase.com/docs/guides/auth/social-sign-in/auth-google) · [카카오 설정](https://supabase.com/docs/guides/auth/social-sign-in/auth-kakao)

## 네이버

로그인 화면에 **네이버 로그인 · 준비 중**이 보이면 Supabase Auth 설정과 아래 네이버 환경 변수를 확인합니다. 웹 배포 환경에 필요한 값을 설정하고 다시 배포하면 로그인 버튼이 활성화됩니다. 확장 프로그램 소스를 업데이트한 뒤에는 확장이 여는 주소의 웹 배포에도 같은 로그인 코드와 설정이 적용됐는지 확인합니다.

1. 네이버 개발자 센터에 myfp용 앱을 등록합니다. 서비스 주소와 Supabase 공급자 설정에 표시되는 콜백 주소를 등록하고, 제공 정보에서 기본 이름에 쓸 별명을 선택합니다. [네이버 로그인 개발 가이드](https://developers.naver.com/docs/login/devguide/devguide.md)
2. 배포 환경에 `SUPABASE_NAVER_PROVIDER` (`custom:myfp-naver` 권장), `NAVER_OAUTH_CLIENT_ID`, `NAVER_OAUTH_CLIENT_SECRET`, `NAVER_OAUTH_BRIDGE_SECRET`을 추가합니다. 중계용 키를 생성할 때는 `node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))"`을 사용하고 결과는 비공개 배포 환경에 보관합니다. PoE 위키와 같은 Supabase를 쓸 경우 myfp에 구분된 공급자 이름과 시크릿을 사용합니다.
3. Supabase Auth에서 수동 OAuth2 공급자를 다음 설정으로 추가합니다. [Supabase 커스텀 공급자 설정](https://supabase.com/docs/guides/auth/custom-oauth-providers)

   | 항목 | 설정 |
   | --- | --- |
   | Identifier | `SUPABASE_NAVER_PROVIDER` 값 |
   | Client ID, Client Secret | myfp의 네이버 앱에서 발급받은 값 |
   | Authorization URL | `https://nid.naver.com/oauth2/authorize` |
   | Token URL | `https://<myfp-host>/api/auth/supabase/naver?action=token` |
   | UserInfo URL | `https://<myfp-host>/api/auth/supabase/naver?action=userinfo` |
   | Scopes | `openid`, `profile` |
   | PKCE | 사용 |
   | Allow users without an email | 사용 |

4. 운영 DB에 `0009_naver_account_provider.sql`을 적용합니다. 배포 주소의 `/login`에서 네이버 버튼이 활성화됐는지 확인하고 기존 로그인, 네이버 테스터 계정의 최초 로그인과 재로그인, 확장 프로그램 연결 화면으로 돌아오기를 확인합니다. 모든 네이버 계정에 공개하려면 사전 검수를 통과해야 합니다. [네이버 사전 검수](https://developers.naver.com/docs/login/verify/verify.md)

## 계정 연결과 검증

- 다른 로그인 수단을 더하려면 먼저 기존 로그인으로 접속한 뒤 **설정 → 로그인 수단**을 사용합니다. 새 공급자 인증을 마치면 이 myfp 계정에 연결됩니다. 다른 계정에 이미 속한 로그인 수단은 연결이 거절됩니다.
- 최초 관리자 자동 지정에 Google 로그인을 쓰면 `ADMIN_EMAILS`에는 Google이 검증한 Gmail 주소나 이메일 도메인과 호스팅 도메인이 일치하는 Google Workspace 주소를 설정합니다. 등록된 Google 계정은 공급자 고유 ID로 다시 로그인합니다. [Google 이메일 소유 확인 기준](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)
- 각 브라우저에서 연결된 공급자로 로그인해 같은 myfp 구매내역을 확인합니다. 서로 다른 두 myfp 계정에서 상대의 주문, 수정, 삭제에 접근할 수 없는지도 확인합니다.
- myfp는 Auth.js 세션 쿠키에 myfp 사용자 UUID를 담습니다. Supabase와 공급자의 OAuth 자격 증명은 서버에서 PKCE 교환과 신원 확인에 사용하고 myfp 계정 기록에는 공급자 ID만 저장합니다. 공유 Supabase Auth 프로젝트가 있을 때 계정 삭제는 myfp 데이터와 연결을 지웁니다.
