import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/app-shell/page-header";
import { PurchaseNaturalSearch } from "@/components/purchase-search/purchase-natural-search";
import { Button, buttonClass } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { db } from "@/lib/db/pool";
import { listPurchases } from "@/lib/db/queries/purchases";
import { seoulToday } from "@/lib/finance/dates";
import { formatPurchaseAmount, PURCHASE_PAGE_SIZE, purchaseFilters } from "@/lib/purchases/input";
import { requireActiveUser } from "@/lib/session";

export const metadata: Metadata = { title: "구매내역" };

type SearchParams = Record<string, string | string[] | undefined>;

export default async function PurchasesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const viewer = await requireActiveUser("/app/purchases");
  const filters = purchaseFilters(await searchParams);
  const { purchases, totals } = await listPurchases(db, viewer.id, filters);
  const count = totals.reduce((sum, total) => sum + total.count, 0);
  const pages = Math.max(1, Math.ceil(count / PURCHASE_PAGE_SIZE));
  const { page, ...criteria } = filters;
  const filtered = Object.values(criteria).some(Boolean);

  function pageLink(target: number) {
    const params = new URLSearchParams(Object.entries(criteria).filter(([, value]) => value));
    if (target > 1) params.set("page", String(target));
    return `/app/purchases${params.size ? `?${params}` : ""}`;
  }

  return (
    <>
      <PageHeader title="구매내역" description="이 계정으로 저장한 주문, 상품과 결제수단을 확인합니다." actions={
        <>
          <Link href="/app/purchases/connections" className={buttonClass("secondary")}>자동 저장 연결</Link>
          <a href="/app/purchases/discover" className={buttonClass("secondary")}>상품 찾기</a>
          <Link href="/app/purchases/new" className={buttonClass()}>주문 등록</Link>
        </>
      } />
      <Card className="mb-5">
        <CardBody className="grid gap-4 py-4">
          <PurchaseNaturalSearch initialQuery={filters.q} today={seoulToday()} />
          <details open={Boolean(filters.from || filters.to || filters.card || filters.minTotal || filters.maxTotal || filters.currency || filters.payment) || undefined}>
            <summary className="w-fit cursor-pointer text-sm font-medium">조건 직접 선택</summary>
            <form action="/app/purchases" className="mt-3 grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Filter name="q" label="상품·쇼핑몰·주문번호" value={filters.q} />
              <Filter name="from" label="시작일" value={filters.from} type="date" />
              <Filter name="to" label="종료일" value={filters.to} type="date" />
              <Filter name="card" label="카드사·별칭·끝 4자리" value={filters.card} />
              <Filter name="payment" label="결제수단" value={filters.payment} />
              <Filter name="currency" label="통화 코드" value={filters.currency} />
              <Filter name="minTotal" label="최소 결제금액" value={filters.minTotal} />
              <Filter name="maxTotal" label="최대 결제금액" value={filters.maxTotal} />
              <div className="flex items-center gap-3 sm:col-span-2 lg:col-span-4">
                <Button type="submit">적용</Button>
                <p className="text-xs text-muted">금액 조건에 통화를 비우면 KRW로 조회합니다.</p>
              </div>
            </form>
          </details>
          {filtered ? <a href="/app/purchases" className="justify-self-start text-sm font-medium underline">검색 조건 지우기</a> : null}
        </CardBody>
      </Card>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{filtered ? "검색 결과" : "저장한 주문"} {count.toLocaleString("ko-KR")}건</h2>
        {count ? <a href="/app/export/purchases" className="text-sm font-medium underline">전체 주문 CSV</a> : null}
      </div>
      {totals.length ? (
        <dl className="mb-4 flex flex-wrap gap-x-6 gap-y-3 rounded-md border border-line bg-surface px-4 py-3">
          {totals.map((entry) => (
            <div key={entry.currency}>
              <dt className="text-xs text-muted">{entry.currency} 합계 · {entry.count}건</dt>
              <dd className="font-semibold tabular-nums">{formatPurchaseAmount(entry.total, entry.currency)}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {purchases.length ? (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {purchases.map((order) => (
            <li key={order.id}>
              <Link href={`/app/purchases/${order.id}`} className="flex min-h-16 items-center justify-between gap-3 px-4 py-3 hover:bg-surface-2">
                <div className="min-w-0">
                  <p className="truncate font-medium">{order.merchant}{order.items[0] ? ` · ${order.items[0].name}` : ""}</p>
                  <p className="truncate text-sm text-muted">{[order.purchasedOn, order.cardIssuer || order.paymentMethod, order.cardLast4 && `•••• ${order.cardLast4}`, order.shopitLabel && `자동 저장: ${order.shopitLabel}`].filter(Boolean).join(" · ")}</p>
                </div>
                <span className="shrink-0 text-sm font-semibold tabular-nums">{formatPurchaseAmount(order.total, order.currency)}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-md border border-line bg-surface px-4 py-6 text-sm text-muted">
          {page > pages ? "이 페이지에는 주문이 없습니다." : filtered ? "조건에 맞는 주문이 없습니다." : "저장된 주문이 없습니다. shopit에서 브라우저와 쇼핑몰을 한 번 연결하면 결제 완료 주문이 여기에 표시됩니다."}
        </p>
      )}
      {pages > 1 || page > pages ? (
        <nav aria-label="구매내역 페이지" className="mt-4 flex flex-wrap items-center gap-3 text-sm">
          {page > 1 ? <a href={pageLink(Math.min(page - 1, pages))} className={buttonClass("secondary", "sm")}>이전</a> : null}
          <span>{Math.min(page, pages)} / {pages}</span>
          {page < pages ? <a href={pageLink(page + 1)} className={buttonClass("secondary", "sm")}>다음</a> : null}
        </nav>
      ) : null}
    </>
  );
}

function Filter({ name, label, value, type }: { name: string; label: string; value: string; type?: "date" }) {
  return (
    <label className="grid min-w-0 gap-1 text-sm font-medium">
      {label}
      <input name={name} type={type} defaultValue={value} className="min-h-11 min-w-0 rounded-md border border-line bg-surface px-3 text-sm" />
    </label>
  );
}
