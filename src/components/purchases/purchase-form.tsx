"use client";

import { useActionState, useState, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { MAX_PURCHASE_ITEMS, type PurchaseInput } from "@/lib/purchases/input";

export const PURCHASE_INPUT_CLASS = "min-h-11 w-full rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink";

function PurchaseField({ label, ...props }: ComponentProps<"input"> & { label: string }) {
  return (
    <label className="grid gap-1.5 text-sm font-medium">
      {label}
      <input className={PURCHASE_INPUT_CLASS} {...props} />
    </label>
  );
}

export function PurchaseForm({ initial, saveAction }: { initial: PurchaseInput; saveAction: (message: string, form: FormData) => Promise<string> }) {
  const [fields, setFields] = useState(initial);
  const [message, action, pending] = useActionState(saveAction, "");
  const [items, setItems] = useState(() => initial.items.map((item, key) => ({ ...item, key, quantity: String(item.quantity) })));
  const [nextKey, setNextKey] = useState(items.length);

  function field(name: Exclude<keyof PurchaseInput, "items">) {
    return {
      name,
      value: fields[name] ?? "",
      onChange: (event: React.FormEvent<HTMLInputElement>) => {
        const value = event.currentTarget.value;
        setFields((current) => ({ ...current, [name]: value }));
      },
    };
  }

  function editItem(key: number, name: "name" | "quantity" | "amount", value: string) {
    setItems((current) => current.map((item) => item.key === key ? { ...item, [name]: value } : item));
  }

  return (
    <form action={action} className="grid gap-6">
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 font-semibold">주문 정보</legend>
        <PurchaseField label="쇼핑몰" required maxLength={120} {...field("merchant")} />
        <PurchaseField label="주문번호" maxLength={120} autoComplete="off" {...field("orderNumber")} />
        <PurchaseField label="주문일" type="date" required min="1900-01-01" max="9999-12-31" {...field("purchasedOn")} onInput={field("purchasedOn").onChange} />
        <PurchaseField label="통화 코드" required maxLength={3} pattern="[A-Za-z]{3}" placeholder="KRW, USD, JPY" {...field("currency")} />
        <PurchaseField label="결제금액" required inputMode="decimal" maxLength={20} {...field("total")} />
        <PurchaseField label="배송비" inputMode="decimal" maxLength={20} {...field("shipping")} />
        <PurchaseField label="할인" inputMode="decimal" maxLength={20} {...field("discount")} />
      </fieldset>
      <fieldset className="grid gap-4 sm:grid-cols-3">
        <legend className="mb-3 font-semibold">결제수단</legend>
        <PurchaseField label="결제수단" placeholder="카드, 네이버페이" maxLength={80} {...field("paymentMethod")} />
        <PurchaseField label="카드사 또는 별칭" maxLength={80} {...field("cardIssuer")} />
        <PurchaseField label="카드 끝 4자리" inputMode="numeric" maxLength={4} pattern="[0-9]{4}" autoComplete="off" {...field("cardLast4")} />
        <p className="text-xs text-muted sm:col-span-3">카드사나 별칭과 끝 4자리만 입력해 주세요.</p>
      </fieldset>
      <fieldset className="grid gap-4">
        <legend className="mb-3 font-semibold">상품</legend>
        {items.map((item, index) => (
          <div key={item.key} className="grid grid-cols-2 items-end gap-3 rounded-md border border-line p-3 sm:grid-cols-[3fr_1fr_2fr_auto]">
            <label className="col-span-2 grid gap-1.5 text-sm font-medium sm:col-span-1">
              상품 {index + 1}
              <input name="itemName" className={PURCHASE_INPUT_CLASS} maxLength={200} value={item.name} onChange={(event) => editItem(item.key, "name", event.target.value)} />
            </label>
            <PurchaseField label="수량" name="itemQuantity" type="number" min={1} max={999} required value={item.quantity} onChange={(event) => editItem(item.key, "quantity", event.target.value)} />
            <PurchaseField label="상품 금액" name="itemAmount" inputMode="decimal" maxLength={20} value={item.amount ?? ""} onChange={(event) => editItem(item.key, "amount", event.target.value)} />
            <Button type="button" variant="ghost" aria-label={`상품 ${index + 1} 빼기`} onClick={() => setItems(items.filter(({ key }) => key !== item.key))}>빼기</Button>
          </div>
        ))}
        <Button type="button" variant="secondary" className="justify-self-start" disabled={items.length >= MAX_PURCHASE_ITEMS} onClick={() => {
          setItems([...items, { key: nextKey, name: "", quantity: "1" }]);
          setNextKey(nextKey + 1);
        }}>상품 추가</Button>
      </fieldset>
      {message ? <p role="alert" className="text-sm font-medium text-danger">{message}</p> : null}
      <Button type="submit" disabled={pending} className="justify-self-start">{pending ? "저장 중…" : "주문 저장"}</Button>
    </form>
  );
}
