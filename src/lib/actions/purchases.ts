"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db/pool";
import { createPurchase, deletePurchase, updatePurchase } from "@/lib/db/queries/purchases";
import { assertSameOrigin } from "@/lib/http/assert-same-origin";
import { parsePurchase } from "@/lib/purchases/input";
import { requireActiveUser } from "@/lib/session";

export async function savePurchaseAction(expectedUserId: string, id: string | null, _message: string, form: FormData): Promise<string> {
  await assertSameOrigin();
  const viewer = await requireActiveUser("/app/purchases");
  if (viewer.id !== expectedUserId) return "계정이 바뀌었습니다. 등록 화면을 다시 열어 주세요.";
  const names = form.getAll("itemName");
  const quantities = form.getAll("itemQuantity");
  const amounts = form.getAll("itemAmount");
  const parsed = parsePurchase({
    merchant: form.get("merchant"), orderNumber: form.get("orderNumber"), purchasedOn: form.get("purchasedOn"),
    currency: form.get("currency"), total: form.get("total"), shipping: form.get("shipping"), discount: form.get("discount"),
    paymentMethod: form.get("paymentMethod"), cardIssuer: form.get("cardIssuer"), cardLast4: form.get("cardLast4"),
    items: names.map((name, index) => ({ name, quantity: quantities[index], amount: amounts[index] })),
  });
  if (!parsed.ok) return parsed.error;

  let target: string;
  try {
    if (id) {
      if (!await updatePurchase(db, viewer.id, id, parsed.value)) return "주문을 찾을 수 없습니다.";
      target = `/app/purchases/${id}`;
    } else {
      const saved = await createPurchase(db, viewer.id, parsed.value);
      if (!saved) return "주문을 저장하지 못했습니다. 다시 시도해 주세요.";
      target = `/app/purchases/${saved.id}${saved.duplicate ? "?duplicate=1" : ""}`;
    }
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") return "같은 쇼핑몰과 주문번호로 등록된 주문이 있습니다.";
    console.error("[purchases] save", error instanceof Error ? error.name : "Error");
    return "주문을 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.";
  }
  revalidatePath("/app/purchases");
  redirect(target);
}

export async function deletePurchaseAction(id: string): Promise<void> {
  await assertSameOrigin();
  const viewer = await requireActiveUser("/app/purchases");
  await deletePurchase(db, viewer.id, id);
  revalidatePath("/app/purchases");
  redirect("/app/purchases");
}
