import assert from "node:assert/strict";
import { test } from "node:test";
import { formatPurchaseAmount, parsePurchase, purchaseFilters } from "../src/lib/purchases/input.ts";

const purchase = {
  merchant: "예시 상점",
  orderNumber: "예시-01",
  purchasedOn: "2026-11-20",
  currency: "USD",
  total: "1,234.56",
  shipping: "0.00",
  cardIssuer: "예시 카드",
  cardLast4: "0047",
  items: [{ name: "예시 상품", amount: "1,234.56", quantity: "2" }],
};

test("주문 통화의 소수 자릿수를 확인하고 금액을 문자열로 보존한다", () => {
  const result = parsePurchase(purchase);
  assert.ok(result.ok);
  assert.equal(result.value.total, "1234.56");
  assert.equal(result.value.shipping, "0");
  assert.deepEqual(result.value.items, [{ name: "예시 상품", amount: "1234.56", quantity: 2 }]);
  assert.equal(formatPurchaseAmount("10000000000000.1200", "USD"), "10,000,000,000,000.12 USD");
  assert.equal(parsePurchase({ ...purchase, currency: "KRW" }).ok, false);
  assert.equal(parsePurchase({ ...purchase, purchasedOn: "2026-02-29" }).ok, false);
});

test("수동 입력과 확장 프로그램 양쪽에서 결제 비밀값을 거부하고 마스킹 정보는 유지한다", () => {
  const card = ["4242", "4242", "4242", "4242"].join("-");
  assert.equal(parsePurchase({ ...purchase, cardIssuer: card }).ok, false);
  assert.equal(parsePurchase({ ...purchase, orderNumber: card }).ok, false);
  assert.equal(parsePurchase({ ...purchase, cardLast4: card }).ok, false);
  assert.equal(parsePurchase({ ...purchase, paymentMethod: "보안코드 123" }).ok, false);
  assert.equal(parsePurchase({ ...purchase, orderNumber: "8218342055917017" }).ok, true);
  assert.equal(parsePurchase(purchase).ok, true);
});

test("검색 조건은 날짜, 통화와 금액 범위를 검증한다", () => {
  assert.equal(purchaseFilters({ from: "2026-02-31", minTotal: "20.09" }).from, "");
  assert.equal(purchaseFilters({ minTotal: "20.09" }).minTotal, "");
  assert.equal(purchaseFilters({ currency: "usd", minTotal: "20.09" }).minTotal, "20.09");
});
