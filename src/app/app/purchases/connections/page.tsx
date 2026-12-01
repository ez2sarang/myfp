import type { Metadata } from "next";
import { PageHeader } from "@/components/app-shell/page-header";
import { Button, buttonClass } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { removeShopitConnection } from "@/lib/actions/shopit";
import { db } from "@/lib/db/pool";
import { listShopitConnections } from "@/lib/db/queries/shopit";
import { requireActiveUser } from "@/lib/session";
import { SHOPIT_MANAGE_PATH } from "@/lib/shopit/connection";

export const metadata: Metadata = { title: "shopit 브라우저 연결 관리" };

export default async function ShopitConnectionsPage() {
  const viewer = await requireActiveUser(SHOPIT_MANAGE_PATH);
  const connections = await listShopitConnections(db, viewer.id);
  return (
    <>
      <PageHeader title="shopit 연결 관리" description="자동 저장을 사용할 브라우저의 shopit 팝업에서 계정을 연결하세요." actions={<a href="/app/purchases" className={buttonClass("secondary")}>구매내역</a>} />
      <Card className="max-w-2xl">
        <CardBody className="py-4">
          {connections.length ? (
            <ul className="divide-y divide-line">
              {connections.map((connection) => (
                <li key={connection.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <p className="font-semibold">{connection.label}</p>
                    <p className="text-sm text-muted">{connection.lastUsedOn ? `최근 사용 ${connection.lastUsedOn}` : "사용 기록 없음"} · 연결 만료 {connection.expiresOn}</p>
                  </div>
                  <form action={removeShopitConnection.bind(null, connection.id)}>
                    <Button type="submit" variant="secondary" aria-label={`${connection.label} 연결 해제`}>연결 해제</Button>
                  </form>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted">자동 저장에 연결된 브라우저가 없습니다.</p>}
        </CardBody>
      </Card>
    </>
  );
}
