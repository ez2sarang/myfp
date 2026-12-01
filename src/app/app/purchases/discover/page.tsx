import type { Metadata } from "next";
import { PageHeader } from "@/components/app-shell/page-header";
import { ProductDiscovery } from "@/components/purchase-search/product-discovery";
import { requireActiveUser } from "@/lib/session";

export const metadata: Metadata = { title: "해외 상품 찾기" };

export default async function DiscoverProductsPage() {
  await requireActiveUser("/app/purchases/discover");
  return (
    <>
      <PageHeader title="해외 상품 찾기" description="연결된 판매처와 공개 웹에서 상품을 찾습니다. 상품 검색어와 검색 조건을 검색 서비스에 전송합니다."
        actions={<a href="/app/purchases" className="inline-flex min-h-11 items-center text-sm font-medium text-brand hover:underline">내 구매내역</a>} />
      <ProductDiscovery />
    </>
  );
}
