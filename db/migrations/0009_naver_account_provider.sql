-- Naver OAuth도 기존 사용자 UUID에 로그인 수단으로 연결할 수 있게 한다.
ALTER TABLE myfp.accounts DROP CONSTRAINT IF EXISTS accounts_provider_check;
ALTER TABLE myfp.accounts ADD CONSTRAINT accounts_provider_check CHECK (provider IN ('google', 'kakao', 'naver', 'credentials'));
