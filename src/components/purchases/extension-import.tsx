"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { parsePurchase, type PurchaseInput } from "@/lib/purchases/input";
import { PurchaseForm } from "./purchase-form";

type Runtime = {
  sendMessage: (extensionId: string, message: object, callback: (response: unknown) => void) => void;
  lastError?: { message?: string };
};

export function ExtensionImport({ draft, saveAction }: { draft: string; saveAction: (message: string, form: FormData) => Promise<string> }) {
  const [order, setOrder] = useState<PurchaseInput>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  function read() {
    const [extensionId, nonce] = draft.split(".");
    const runtime = (globalThis as typeof globalThis & { chrome?: { runtime?: Runtime } }).chrome?.runtime;
    if (!runtime?.sendMessage) {
      setMessage("확장 프로그램을 확인할 수 없습니다. 설치한 브라우저에서 주문을 다시 열어 주세요.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      runtime.sendMessage(extensionId, { type: "myfp:read-order", nonce }, (response) => {
        setBusy(false);
        if (runtime.lastError || typeof response !== "object" || response === null || !("ok" in response) || response.ok !== true || !("order" in response)) {
          setMessage("저장 후보가 만료됐거나 이 탭에서 열 수 없습니다. 주문 화면에서 확장 프로그램을 다시 눌러 주세요.");
          return;
        }
        const parsed = parsePurchase(response.order);
        if (parsed.ok) setOrder(parsed.value);
        else setMessage(`${parsed.error} 주문을 직접 등록할 수 있습니다.`);
      });
    } catch {
      setBusy(false);
      setMessage("확장 프로그램에 연결하지 못했습니다. 주문 화면에서 다시 시작해 주세요.");
    }
  }

  if (order) return <PurchaseForm initial={order} saveAction={saveAction} />;
  return (
    <div className="grid justify-items-start gap-3">
      <p className="text-sm text-muted">현재 브라우저에서 읽은 주문을 미리 봅니다. 확인 후 주문 저장을 누르면 계정에 등록됩니다.</p>
      <Button onClick={read} disabled={busy}>{busy ? "가져오는 중…" : "주문 정보 가져오기"}</Button>
      {message ? <p role="alert" className="text-sm text-danger">{message}</p> : null}
      <Link href="/app/purchases/new" className="text-sm font-medium underline">직접 등록</Link>
    </div>
  );
}
