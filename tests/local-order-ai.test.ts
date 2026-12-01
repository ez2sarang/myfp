import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const moduleSource = readFileSync(new URL("../extension/local-order-ai.js", import.meta.url), "utf8").replaceAll("export ", "");
const fixture = {
  merchant: "모의 상점",
  fields: [
    { label: "orderNumber", text: "# SHOPIT-SYN-1" },
    { label: "orderDate", text: "2026년 11월 27일 13:12" },
    { label: "total", text: "35,900원" },
    { label: "paymentMethod", text: "이 정보는 모델로 전달하지 않음" },
  ],
  metadata: { paymentMethod: "카드", cardIssuer: "신한카드", cardLast4: "7391", shipping: "0", discount: "1200", currency: "KRW" },
  items: [
    { name: "테스트 원두", quantity: "2개", amount: "35,900원" },
    { name: "커피 필터", quantity: "1개", amount: undefined },
  ],
};

type LlmValues = {
  fields: { index: number; label: string; text: string }[];
  items: { index: number; name: string; quantity: string; amount?: string }[];
};
type OrderResponse = { fields: { index: number; quote: string }[]; items: LlmValues["items"] };
type Availability = "available" | "downloadable" | "downloading" | "unavailable";
type LlmConfig = { expectedInputs: { type: string; languages: string[] }[]; expectedOutputs: { type: string; languages: string[] }[] };

function faithfulResponse(data: LlmValues): OrderResponse {
  return {
    fields: data.fields.map(({ index, label, text }) => ({
      index,
      quote: label === "orderDate" ? text.split(" 13:12")[0] : label === "orderNumber" ? text.replace(/^#\s*/, "") : text,
    })),
    items: data.items,
  };
}

function fakeModel({ status = "available", active = false, reply = faithfulResponse }:
  { status?: Availability; active?: boolean; reply?: (input: LlmValues) => unknown } = {}) {
  let created = 0;
  let prompted = 0;
  let destroyed = 0;
  const LanguageModel = {
    availability: async (options: LlmConfig) => {
      assert.equal(options.expectedInputs[0].type, "text");
      assert.equal(options.expectedInputs[0].languages.join(), "en");
      assert.equal(options.expectedOutputs[0].languages.join(), "en");
      return status;
    },
    create: async () => {
      created++;
      return {
        prompt: async (message: string, { responseConstraint, signal }: { responseConstraint: { required: string[] }; signal: AbortSignal }) => {
          prompted++;
          assert.ok(signal instanceof AbortSignal);
          assert.equal(responseConstraint.required.join(), "fields,items");
          assert.match(message, /^[\x20-\x7e\n]+$/);
          const data = JSON.parse(message.slice(message.lastIndexOf("\n") + 1)) as LlmValues;
          assert.ok(!data.fields.some((entry) => entry.label === "paymentMethod"));
          assert.ok(!("merchant" in data));
          assert.ok(!("metadata" in data));
          assert.ok(!message.includes("7391"));
          return JSON.stringify(reply(data));
        },
        destroy: () => { destroyed++; },
      };
    },
  };
  const actions = runInNewContext(moduleSource + "\n({prepareShopitOrderAI, interpretShopitReceipt})", {
    LanguageModel, Intl, AbortSignal, navigator: { userActivation: { isActive: active } },
  }) as {
    prepareShopitOrderAI: () => Promise<boolean>;
    interpretShopitReceipt: (evidence: unknown, options?: { startAttempt: () => boolean | Promise<boolean> }) => Promise<unknown>;
  };
  return { ...actions, counters: () => ({ created, prompted, destroyed }) };
}

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

test("local model copies quoted receipt evidence and does not receive the merchant or payment method", async () => {
  const model = fakeModel();
  assert.deepEqual(plain(await model.interpretShopitReceipt(fixture)), {
    merchant: "모의 상점", orderNumber: "SHOPIT-SYN-1", purchasedOn: "2026-11-27", currency: "KRW", total: "35900",
    paymentMethod: "카드", cardIssuer: "신한카드", cardLast4: "7391", shipping: "0", discount: "1200",
    items: [{ name: "테스트 원두", quantity: 2, amount: "35900" }, { name: "커피 필터", quantity: 1 }],
  });
  assert.deepEqual(model.counters(), { created: 1, prompted: 1, destroyed: 1 });
});

test("invented or clipped totals, quantity changes, and missing item rows are rejected", async () => {
  const alterations = [
    (response: OrderResponse) => { response.fields[2].quote = response.fields[2].quote.slice(3); },
    (response: OrderResponse) => { response.fields[2].quote = "10000"; },
    (response: OrderResponse) => { response.items[0].quantity = "55"; },
    (response: OrderResponse) => { response.items[0].index = response.items[1].index; },
    (response: OrderResponse) => { response.items.pop(); },
  ];
  for (const alter of alterations) {
    const model = fakeModel({ reply: (input) => {
      const response = faithfulResponse(input);
      alter(response);
      return response;
    } });
    assert.equal(await model.interpretShopitReceipt(fixture), null);
    assert.equal(model.counters().destroyed, 1);
  }
});

test("ambiguous displayed totals, incomplete products and full card evidence never reach the model", async () => {
  const model = fakeModel();
  const ambiguous = { ...fixture, fields: [...fixture.fields, { label: "total", text: "36,900원" }] };
  const dollars = { ...fixture, fields: fixture.fields.map((field) => field.label === "total" ? { ...field, text: "$359" } : field) };
  const crossCurrency = { ...fixture, fields: [...fixture.fields, { label: "currency", text: "USD" }] };
  const incomplete = { ...fixture, items: [{ name: "테스트 원두" }] };
  const payment = ["4".repeat(1) + "1".repeat(3), ...Array(3).fill("1".repeat(4))].join("-");
  const pan = { ...fixture, fields: fixture.fields.map((field) => field.label === "orderNumber" ? { ...field, text: payment } : field) };
  for (const value of [ambiguous, dollars, crossCurrency, incomplete, pan]) {
    assert.equal(await model.interpretShopitReceipt(value), null);
  }
  assert.deepEqual(model.counters(), { created: 0, prompted: 0, destroyed: 0 });
});

test("short displayed dates need an unambiguous day and month and dollar signs need a currency code", async () => {
  const model = fakeModel();
  const receipt = (date: string) => ({
    ...fixture,
    metadata: undefined,
    fields: [
      { label: "orderNumber", text: "FIXTURE-1" },
      { label: "orderDate", text: date },
      { label: "total", text: "$39.99" },
      { label: "currency", text: "USD" },
    ],
    items: [{ name: "Sample lamp", quantity: "1" }],
  });
  for (const date of ["27/11/2026", "11/27/2026", "2026-11-27", "November 27, 2026"]) {
    assert.deepEqual(plain(await model.interpretShopitReceipt(receipt(date))), {
      merchant: "모의 상점", orderNumber: "FIXTURE-1", purchasedOn: "2026-11-27", currency: "USD", total: "39.99",
      items: [{ name: "Sample lamp", quantity: 1 }],
    });
  }
  assert.equal(await model.interpretShopitReceipt(receipt("06/11/2026")), null);
  assert.equal(await model.interpretShopitReceipt(receipt("Janitor 27, 2026")), null);
  assert.equal(await model.interpretShopitReceipt(receipt("27/02/2026 28/02/2026")), null);
});

test("order detection never starts a download, preparation needs the current user gesture", async () => {
  const idle = fakeModel({ status: "downloadable" });
  let attempts = 0;
  const options = { startAttempt: () => { attempts++; return false; } };
  assert.equal(await idle.interpretShopitReceipt(fixture, options), null);
  assert.equal(attempts, 0);
  assert.equal(await idle.prepareShopitOrderAI(), false);
  assert.deepEqual(idle.counters(), { created: 0, prompted: 0, destroyed: 0 });
  const userClick = fakeModel({ status: "downloadable", active: true });
  assert.equal(await userClick.prepareShopitOrderAI(), true);
  assert.deepEqual(userClick.counters(), { created: 1, prompted: 0, destroyed: 1 });
  const unavailable = fakeModel({ status: "unavailable", active: true });
  assert.equal(await unavailable.interpretShopitReceipt(fixture), null);
  assert.equal(await unavailable.prepareShopitOrderAI(), false);
  const available = fakeModel();
  assert.equal(await available.interpretShopitReceipt(fixture, options), null);
  assert.equal(attempts, 1);
  assert.deepEqual(available.counters(), { created: 0, prompted: 0, destroyed: 0 });
});

test("deterministic metadata survives the model but invalid payment details and unrelated currency amounts are dropped", async () => {
  const model = fakeModel({ reply: (input) => {
    const response = faithfulResponse(input);
    delete response.items[0].amount;
    return response;
  } });
  const order = await model.interpretShopitReceipt({ ...fixture,
    metadata: { currency: "USD", shipping: "25", paymentMethod: "test@example.com", cardLast4: "11111111" },
  });
  assert.deepEqual(plain(order), {
    merchant: "모의 상점", orderNumber: "SHOPIT-SYN-1", purchasedOn: "2026-11-27", currency: "KRW", total: "35900",
    items: [{ name: "테스트 원두", quantity: 2, amount: "35900" }, { name: "커피 필터", quantity: 1 }],
  });
});
