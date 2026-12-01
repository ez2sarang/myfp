import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/app-shell/page-header";
import { ExtensionImport } from "@/components/purchases/extension-import";
import { buttonClass } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { savePurchaseAction } from "@/lib/actions/purchases";
import { requireActiveUser } from "@/lib/session";

const DRAFT_ID = /^[a-p]{32}\.[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export const metadata: Metadata = { title: "확장 프로그램 주문 가져오기" };

export default async function CapturePurchasePage({ searchParams }: { searchParams: Promise<{ draft?: string | string[] }> }) {
  const { draft } = await searchParams;
  const validDraft = typeof draft === "string" && DRAFT_ID.test(draft) ? draft : "";
  const { id } = await requireActiveUser(validDraft ? `/app/purchases/capture?draft=${validDraft}` : "/app/purchases/capture");
  return (
    <>
      <PageHeader title="확장 프로그램 주문 가져오기" actions={<a href="/app/purchases" className={buttonClass("secondary")}>구매내역</a>} />
      <Card className="max-w-4xl">
        <CardBody className="py-6">
          {validDraft ? <ExtensionImport draft={validDraft} saveAction={savePurchaseAction.bind(null, id, null)} /> : (
            <p className="text-sm text-muted">주문 화면의 확장 프로그램에서 시작하거나 <Link href="/app/purchases/new" className="font-medium underline">직접 등록</Link>해 주세요.</p>
          )}
        </CardBody>
      </Card>
    </>
  );
}
