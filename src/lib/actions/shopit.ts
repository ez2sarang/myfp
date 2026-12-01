"use server";

import { revalidatePath } from "next/cache";
import { db, withTransaction } from "@/lib/db/pool";
import { addShopitConnection, MAX_SHOPIT_CONNECTIONS, revokeShopitConnection } from "@/lib/db/queries/shopit";
import { assertSameOrigin } from "@/lib/http/assert-same-origin";
import { requireActiveUser } from "@/lib/session";
import { createShopitToken, SHOPIT_CONNECT_PATH, SHOPIT_MANAGE_PATH, shopitLabel } from "@/lib/shopit/connection";

export type ShopitConnectionResult = { ok: true; token: string; id: string } | { ok: false; error: string };

export async function issueShopitConnection(expectedUserId: string, browserLabel: string): Promise<ShopitConnectionResult> {
  await assertSameOrigin();
  const viewer = await requireActiveUser(SHOPIT_CONNECT_PATH);
  if (viewer.id !== expectedUserId) return { ok: false, error: "로그인한 계정이 바뀌었습니다. 확장 프로그램에서 연결을 다시 시작해 주세요." };
  const label = shopitLabel(browserLabel);
  if (!label) return { ok: false, error: "브라우저 별칭을 글자가 포함된 40자 이내로 입력해 주세요." };
  const { token, hash } = createShopitToken();
  try {
    const id = await withTransaction((tx) => addShopitConnection(tx, viewer.id, label, hash));
    if (!id) return { ok: false, error: `브라우저는 최대 ${MAX_SHOPIT_CONNECTIONS}개까지 연결할 수 있습니다.` };
    revalidatePath(SHOPIT_MANAGE_PATH);
    return { ok: true, token, id };
  } catch {
    return { ok: false, error: "브라우저를 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요." };
  }
}

export async function removeShopitConnection(id: string): Promise<void> {
  await assertSameOrigin();
  const viewer = await requireActiveUser(SHOPIT_MANAGE_PATH);
  await revokeShopitConnection(db, viewer.id, id);
  revalidatePath(SHOPIT_MANAGE_PATH);
}
