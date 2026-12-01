"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { removeShopitConnection, type ShopitConnectionResult } from "@/lib/actions/shopit";
import { PURCHASE_INPUT_CLASS } from "./purchase-form";

type IssueConnection = (label: string) => Promise<ShopitConnectionResult>;
type ChromeRuntime = {
  sendMessage?: (extensionId: string, data: object, reply: (response: unknown) => void) => void;
  lastError?: unknown;
};

export function ShopitConnect({ device, issueAction }: { device: string; issueAction: IssueConnection }) {
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const [extensionId, nonce] = device.split(".");
    const runtime = (globalThis as typeof globalThis & { chrome?: { runtime?: ChromeRuntime } }).chrome?.runtime;
    if (!runtime?.sendMessage) {
      setError("shopit 확장 프로그램이 이 탭에 연결되지 않았습니다. 확장 프로그램에서 다시 시작해 주세요.");
      return;
    }

    setBusy(true);
    setError("");
    try {
      function send(type: string, token?: string) {
        return new Promise<boolean>((resolve) => {
          try {
            runtime!.sendMessage!(extensionId, { type, nonce, ...(token && { token }) }, (reply) => {
              resolve(!runtime!.lastError && typeof reply === "object" && reply !== null && "ok" in reply && reply.ok === true);
            });
          } catch {
            resolve(false);
          }
        });
      }
      if (!await send("shopit:verify-connection")) {
        setError("shopit이 연 연결 탭을 확인하지 못했습니다. 확장 프로그램에서 다시 시작해 주세요.");
        return;
      }
      const result = await issueAction(String(data.get("browserLabel") ?? ""));
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const accepted = await send("shopit:connect", result.token);
      if (accepted) {
        setConnected(true);
      } else {
        await removeShopitConnection(result.id);
        setError("이 연결 탭이 만료되었거나 shopit에서 열지 않은 탭입니다. 확장 프로그램에서 다시 시작해 주세요.");
      }
    } catch {
      setError("연결을 완료하지 못했습니다. 확장 프로그램에서 다시 시작해 주세요.");
    } finally {
      setBusy(false);
    }
  }

  if (connected) {
    return (
      <div className="grid gap-3">
        <p role="status" className="font-semibold">이 브라우저를 연결했습니다.</p>
        <p className="text-sm text-muted">shopit 팝업에서 자동 저장을 허용할 쇼핑몰을 선택해 주세요.</p>
        <Link href="/app/purchases/connections" className="w-fit text-sm font-medium underline">연결 관리</Link>
      </div>
    );
  }

  return (
    <form onSubmit={connect} className="grid justify-items-start gap-4">
      <p className="text-sm text-muted">연결 후 허용한 쇼핑몰에서 결제가 완료되면 상품·결제금액과 화면에 표시된 결제수단이 이 myfp 계정에 자동 저장됩니다.</p>
      <p className="text-sm text-muted">웹에서 로그아웃한 뒤에도 브라우저 연결은 유지됩니다. 연결 관리 화면에서 언제든 해제할 수 있습니다.</p>
      <label className="grid w-full max-w-sm gap-1.5 text-sm font-medium">
        브라우저 별칭
        <input name="browserLabel" className={PURCHASE_INPUT_CLASS} required maxLength={40} placeholder="예: 집 Chrome" />
      </label>
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <Button type="submit" disabled={busy}>{busy ? "연결 중…" : "동의하고 연결"}</Button>
    </form>
  );
}
