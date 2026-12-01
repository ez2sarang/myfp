import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/app-shell/page-header";
import { Button, buttonClass } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { deletePurchaseAction } from "@/lib/actions/purchases";
import { db } from "@/lib/db/pool";
import { getPurchase } from "@/lib/db/queries/purchases";
import { formatPurchaseAmount } from "@/lib/purchases/input";
import { requireActiveUser } from "@/lib/session";

export const metadata: Metadata = { title: "주문 상세" };

export default async function PurchaseDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ duplicate?: string }> }) {
  const { id } = await params;
  const viewer = await requireActiveUser("/app/purchases");
  const order = await getPurchase(db, viewer.id, id);
  if (!order) notFound();
  const { duplicate } = await searchParams;
  const price = (amount: string) => formatPurchaseAmount(amount, order.currency);

  return (
    <>
      <PageHeader title="주문 상세" description={order.merchant} actions={
        <>
          <a href="/app/purchases" className={buttonClass("secondary")}>구매내역</a>
          <Link href={`/app/purchases/${id}/edit`} className={buttonClass()}>수정</Link>
        </>
      } />
      {duplicate === "1" ? <p role="status" className="mb-4 text-sm font-medium">같은 주문은 이미 저장되어 있습니다.</p> : null}
      <Card className="max-w-4xl">
        <CardBody className="grid gap-6 py-6">
          <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
            <Detail label="결제금액" value={price(order.total)} />
            <Detail label="주문일" value={order.purchasedOn} />
            <Detail label="주문번호" value={order.orderNumber} />
            <Detail label="배송비" value={order.shipping ? price(order.shipping) : null} />
            <Detail label="할인" value={order.discount ? price(order.discount) : null} />
            <Detail label="결제수단" value={order.paymentMethod} />
            <Detail label="카드" value={[order.cardIssuer, order.cardLast4 && `•••• ${order.cardLast4}`].filter(Boolean).join(" ")} />
            {order.shopitLabel ? <Detail label="자동 저장 브라우저" value={order.shopitLabel} /> : null}
          </dl>
          <section>
            <h2 className="mb-2 font-semibold">상품</h2>
            {order.items.length ? (
              <ul className="divide-y divide-line border-y border-line">
                {order.items.map((item, index) => (
                  <li key={index} className="flex flex-wrap justify-between gap-2 py-3 text-sm">
                    <span className="break-words">{item.name} · {item.quantity}개</span>
                    {item.amount ? <span className="tabular-nums">{price(item.amount)}</span> : null}
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted">등록된 상품 정보가 없습니다.</p>}
          </section>
          <details>
            <summary className="w-fit cursor-pointer text-sm font-medium text-danger">주문 삭제</summary>
            <form action={deletePurchaseAction.bind(null, id)} className="mt-3 flex flex-wrap items-center gap-3">
              <p className="text-sm text-muted">이 주문을 계정에서 삭제합니다.</p>
              <Button type="submit" variant="danger">삭제 확인</Button>
            </form>
          </details>
        </CardBody>
      </Card>
    </>
  );
}

function Detail({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted">{label}</dt>
      <dd className="mt-1 break-words font-semibold tabular-nums">{value || "미확인"}</dd>
    </div>
  );
}
