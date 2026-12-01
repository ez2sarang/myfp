import type { Purchase } from "../db/queries/purchases.ts";
import { toCsv } from "../finance/csv.ts";

export function purchaseCsv(orders: Purchase[]): string {
  return toCsv(
    ["쇼핑몰", "주문번호", "주문일", "통화", "결제금액", "배송비", "할인", "결제수단", "카드사 또는 별칭", "카드 끝 4자리", "상품 목록", "자동 수집 브라우저"],
    orders.map((p) => [p.merchant, p.orderNumber, p.purchasedOn, p.currency, p.total, p.shipping, p.discount,
      p.paymentMethod, p.cardIssuer, p.cardLast4, JSON.stringify(p.items), p.shopitLabel]),
  );
}
