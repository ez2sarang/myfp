import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const manifest = JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8"));
const config = readFileSync(new URL("../extension/config.js", import.meta.url), "utf8").replaceAll("export const ", "const ");
const worker = readFileSync(new URL("../extension/worker.js", import.meta.url), "utf8").replace(/^import [^\n]+\n/, "");
const extraction = readFileSync(new URL("../extension/extract-order.js", import.meta.url), "utf8").replace("export function", "function");

type Sender = { id?: string; url?: string; origin?: string; frameId?: number; tab?: { id: number } };
type Reply = { ok: boolean; order?: unknown };
type Listener = (message: object, sender: Sender, respond: (reply: Reply) => void) => boolean | undefined;

test("extension requests only the current tab and exposes the review page", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ["activeTab", "scripting", "storage"]);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.content_scripts, undefined);
  assert.deepEqual(manifest.externally_connectable.matches, ["https://myfp.pineai.dev/app/purchases/capture*"]);
});

test("shopit icons are packaged as square PNGs at each declared size", () => {
  assert.deepEqual(Object.keys(manifest.icons), ["16", "32", "48", "128"]);
  assert.deepEqual(Object.keys(manifest.action.default_icon), ["16", "24", "32"]);
  for (const icons of [manifest.icons, manifest.action.default_icon]) {
    for (const [size, filename] of Object.entries<string>(icons)) {
      const icon = readFileSync(new URL(`../extension/${filename}`, import.meta.url));
      assert.equal(icon.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      assert.equal(icon.readUInt32BE(16), Number(size));
      assert.equal(icon.readUInt32BE(20), Number(size));
    }
  }
  const popup = readFileSync(new URL("../extension/popup.html", import.meta.url), "utf8");
  assert.ok(popup.includes(`src="${manifest.icons[48]}"`));
});

test("extension rejects a cancelled or unpaid order on an eligible order detail page", () => {
  const url = "https://example.com/order-details";
  function element(text: string, attributes: Record<string, string> = {}) {
    return { innerText: text, childElementCount: 0, getClientRects: () => [1], closest: () => null, matches: () => false, getAttribute: (name: string) => attributes[name] ?? null };
  }
  for (const [structured, status] of [[true, "OrderCancelled"], [false, "Payment status: Pending"], [false, "결제 상태: 결제 실패"]] as const) {
    const order = { ...element("", { itemtype: "https://schema.org/Order" }), querySelectorAll: queryOrder };
    const state = { ...element(status, { content: status }), parentElement: { closest: () => order } };
    function queryOrder(selector: string) {
      if (selector.includes('itemprop~="orderStatus"')) return structured ? [state] : [];
      if (selector.startsWith("span, dt,")) return structured ? [] : [element("Order status: Processing"), state];
      return [];
    }
    const result = runInNewContext(`${extraction}\nextractOrder(input)`, {
      URL, location: { href: url }, input: url,
      document: { querySelectorAll: (selector: string) => selector === "[itemscope][itemtype]" ? [order] : [] },
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /취소, 결제 실패 또는 미결제/);
  }
});

test("extension releases a purchase only once in its original capture tab", async () => {
  const entries: Record<string, unknown> = {};
  const extensionId = "abcdefghijklmnopabcdefghijklmnop";
  const nonce = "2ede5c67-019f-4cb9-8a7a-450e3051d23a";
  const extensionOrigin = `chrome-extension://${extensionId}`;
  const appOrigin = "https://myfp.pineai.dev";
  let internal: Listener | undefined;
  let external: Listener | undefined;
  let reviewUrl = "";

  runInNewContext(`${config}\n${worker}`, {
    URL, crypto: { randomUUID: () => nonce },
    chrome: {
      runtime: {
        id: extensionId, getURL: (name: string) => `${extensionOrigin}/${name}`,
        onMessage: { addListener: (callback: Listener) => { internal = callback; } },
        onMessageExternal: { addListener: (callback: Listener) => { external = callback; } },
      },
      tabs: {
        create: async () => ({ id: 42 }),
        update: async (_: number, data: { url: string }) => { reviewUrl = data.url; },
        onRemoved: { addListener: () => {} },
      },
      storage: {
        session: {
          get: async (key?: string) => key ? { [key]: entries[key] } : { ...entries },
          set: async (items: Record<string, unknown>) => { Object.assign(entries, items); },
          remove: async (keys: string | string[]) => { for (const key of [keys].flat()) delete entries[key]; },
        },
      },
    },
  });

  assert.ok(internal && external);
  const request = (listener: Listener, message: object, sender: Sender) => new Promise<Reply>((resolve, reject) => {
    if (listener(message, sender, resolve) !== true) reject(new Error("Message was not handled"));
  });
  const order = { merchant: "Store Test", total: "13500" };
  assert.equal((await request(internal, { type: "myfp:open-order", order }, { id: extensionId, url: `${extensionOrigin}/popup.html` })).ok, true);
  assert.equal(reviewUrl, `${appOrigin}/app/purchases/capture?draft=${extensionId}.${nonce}`);
  const read = { type: "myfp:read-order", nonce };
  assert.equal((await request(external, read, { origin: appOrigin, url: reviewUrl, tab: { id: 43 }, frameId: 0 })).ok, false);
  assert.equal((await request(external, read, { origin: appOrigin, url: reviewUrl, tab: { id: 42 }, frameId: 1 })).ok, false);
  assert.equal((await request(external, read, { origin: appOrigin, url: reviewUrl.replace("capture", "other"), tab: { id: 42 }, frameId: 0 })).ok, false);
  const original = { origin: appOrigin, url: reviewUrl, tab: { id: 42 }, frameId: 0 };
  const [first, concurrent] = await Promise.all([request(external, read, original), request(external, read, original)]);
  assert.equal(first.ok, true);
  assert.deepEqual(first.order, order);
  assert.equal(concurrent.ok, false);
  assert.equal((await request(external, read, original)).ok, false);
  assert.deepEqual(entries, {});
});
