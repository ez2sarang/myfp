import { db, withTransaction } from "@/lib/db/pool";
import { createPurchase } from "@/lib/db/queries/purchases";
import { claimShopitReceipt, findShopitWriter, revokeShopitToken, useShopitConnection } from "@/lib/db/queries/shopit";
import { parsePurchase } from "@/lib/purchases/input";
import { shopitBearerHash, shopitReceiptHash } from "@/lib/shopit/connection";

const MAX_BYTES = 64 * 1024;
const HEADERS = { "Cache-Control": "private, no-store" };

function fail(status: number, error: string) {
  return Response.json({ ok: false, error }, { status, headers: HEADERS });
}

async function orderFromRequest(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" || !request.body) {
    return { error: fail(415, "content-type") };
  }
  if (Number(request.headers.get("content-length")) > MAX_BYTES) return { error: fail(413, "body-too-large") };
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > MAX_BYTES) {
        void reader.cancel().catch(() => {});
        return { error: fail(413, "body-too-large") };
      }
      text += decoder.decode(part.value, { stream: true });
    }
    const input: unknown = JSON.parse(text + decoder.decode());
    const parsed = parsePurchase(input && typeof input === "object" && "order" in input ? input.order : null);
    if (!parsed.ok || !parsed.value.orderNumber || !parsed.value.items.length) return { error: fail(422, "order-details") };
    return { order: parsed.value, receiptHash: shopitReceiptHash(parsed.value.merchant, parsed.value.orderNumber) };
  } catch {
    return { error: fail(400, "invalid-json") };
  } finally {
    reader.releaseLock();
  }
}

export async function POST(request: Request) {
  const hash = shopitBearerHash(request.headers.get("authorization"));
  if (!hash) return fail(401, "connection");
  const parsed = await orderFromRequest(request);
  if (!parsed.order) return parsed.error;
  const order = parsed.order;
  try {
    return await withTransaction(async (tx) => {
      const writer = await findShopitWriter(tx, hash);
      if (!writer) return fail(401, "connection");
      const firstCapture = await claimShopitReceipt(tx, writer.userId, parsed.receiptHash);
      const result = firstCapture ? await createPurchase(tx, writer.userId, order, writer.label) : { duplicate: true };
      if (!result) throw new Error("Concurrent order removal");
      await useShopitConnection(tx, writer.id);
      return Response.json({ ok: true, duplicate: result.duplicate }, { status: result.duplicate ? 200 : 201, headers: HEADERS });
    });
  } catch {
    return fail(503, "retry");
  }
}

export async function DELETE(request: Request) {
  const hash = shopitBearerHash(request.headers.get("authorization"));
  if (!hash) return fail(401, "connection");
  try {
    await revokeShopitToken(db, hash);
    return new Response(null, { status: 204, headers: HEADERS });
  } catch {
    return fail(503, "retry");
  }
}
