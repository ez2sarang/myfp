import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/app-shell/page-header";
import { PurchaseForm } from "@/components/purchases/purchase-form";
import { buttonClass } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { savePurchaseAction } from "@/lib/actions/purchases";
import { db } from "@/lib/db/pool";
import { getPurchase } from "@/lib/db/queries/purchases";
import { requireActiveUser } from "@/lib/session";

export const metadata: Metadata = { title: "주문 수정" };

export default async function EditPurchasePage({ params }: { params: Promise<{ id: string }> }) {
  const viewer = await requireActiveUser("/app/purchases");
  const { id } = await params;
  const order = await getPurchase(db, viewer.id, id);
  if (!order) notFound();
  return (
    <>
      <PageHeader title="주문 수정" actions={<Link href={`/app/purchases/${id}`} className={buttonClass("secondary")}>주문 상세</Link>} />
      <Card className="max-w-4xl">
        <CardBody className="py-6">
          <PurchaseForm saveAction={savePurchaseAction.bind(null, viewer.id, id)} initial={{ ...order, orderNumber: order.orderNumber ?? undefined, shipping: order.shipping ?? undefined,
            discount: order.discount ?? undefined, paymentMethod: order.paymentMethod ?? undefined, cardIssuer: order.cardIssuer ?? undefined, cardLast4: order.cardLast4 ?? undefined }} />
        </CardBody>
      </Card>
    </>
  );
}
