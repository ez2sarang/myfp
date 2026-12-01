import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/app-shell/page-header";
import { ShopitConnect } from "@/components/purchases/shopit-connect";
import { buttonClass } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { issueShopitConnection } from "@/lib/actions/shopit";
import { requireActiveUser } from "@/lib/session";
import { SHOPIT_CONNECT_PATH, validShopitDevice } from "@/lib/shopit/connection";

export const metadata: Metadata = { title: "shopit 브라우저 연결" };

export default async function ConnectShopitPage({ searchParams }: { searchParams: Promise<{ device?: string | string[] }> }) {
  const { device } = await searchParams;
  const valid = validShopitDevice(device);
  const viewer = await requireActiveUser(valid ? `${SHOPIT_CONNECT_PATH}?device=${device}` : SHOPIT_CONNECT_PATH);
  return (
    <>
      <PageHeader title="shopit 브라우저 연결" actions={<Link href="/app/purchases/connections" className={buttonClass("secondary")}>연결 관리</Link>} />
      <Card className="max-w-2xl">
        <CardBody className="py-6">
          {valid ? <ShopitConnect device={device} issueAction={issueShopitConnection.bind(null, viewer.id)} /> : (
            <p className="text-sm text-muted">자동 저장을 연결하려는 브라우저에서 shopit 팝업의 계정 연결을 눌러 주세요.</p>
          )}
        </CardBody>
      </Card>
    </>
  );
}
