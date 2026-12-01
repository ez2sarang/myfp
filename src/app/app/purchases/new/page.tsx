import type { Metadata } from "next";
import { PageHeader } from "@/components/app-shell/page-header";
import { PurchaseForm } from "@/components/purchases/purchase-form";
import { buttonClass } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { savePurchaseAction } from "@/lib/actions/purchases";
import { seoulToday } from "@/lib/finance/dates";
import { requireActiveUser } from "@/lib/session";

export const metadata: Metadata = { title: "주문 등록" };

export default async function NewPurchasePage() {
  const { id } = await requireActiveUser("/app/purchases/new");
  return (
    <>
      <PageHeader title="주문 등록" actions={<a href="/app/purchases" className={buttonClass("secondary")}>구매내역</a>} />
      <Card className="max-w-4xl">
        <CardBody className="py-6">
          <PurchaseForm saveAction={savePurchaseAction.bind(null, id, null)} initial={{ merchant: "", purchasedOn: seoulToday(), currency: "KRW", total: "", items: [{ name: "", quantity: 1 }] }} />
        </CardBody>
      </Card>
    </>
  );
}
