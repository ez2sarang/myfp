import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";

const manifest = JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8"));
const config = readFileSync(new URL("../extension/config.js", import.meta.url), "utf8").replaceAll("export const ", "const ");
const withoutImports = (code: string) => code.replace(/^import [^\n]+\n/gm, "");
const worker = withoutImports(readFileSync(new URL("../extension/worker.js", import.meta.url), "utf8"));
const extraction = readFileSync(new URL("../extension/extract-order.js", import.meta.url), "utf8").replace("export function", "function");
const stores = readFileSync(new URL("../extension/auto-stores.js", import.meta.url), "utf8").replace(/^export /gm, "");
const runtime = withoutImports(readFileSync(new URL("../extension/auto-runtime.js", import.meta.url), "utf8")).replace(/^export /gm, "");
const watcher = readFileSync(new URL("../extension/auto-watch.js", import.meta.url), "utf8");

type Sender = { id?: string; url?: string; origin?: string; frameId?: number; tab?: { id: number }; documentId?: string; documentLifecycle?: string };
type Reply = { ok: boolean; order?: unknown };
type Listener = (message: object, sender: Sender, respond: (reply: Reply) => void) => boolean | undefined;

test("shopit declares optional HTTPS capability without any required host grant", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ["activeTab", "scripting", "storage", "alarms"]);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.content_scripts, undefined);
  assert.deepEqual(manifest.optional_host_permissions, ["https://*/*"]);
  const popup = readFileSync(new URL("../extension/popup.js", import.meta.url), "utf8");
  assert.doesNotMatch(popup, /https:\/\/\*\/\*/);
  assert.deepEqual(manifest.externally_connectable.matches, ["https://myfp.pineai.dev/app/purchases/capture*", "https://myfp.pineai.dev/app/purchases/connect*"]);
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

test("watcher obtains only path rules and sends a collection signal at approved completion locations", async () => {
  const registry = runInNewContext(`${stores}\n[...AUTO_STORES, createCustomStore({completionUrl:'https://checkout.example.com/order/done/*', paidText:'Payment confirmed'})]`, { URL }) as { origins: string[]; pathname: string; pathPrefix?: boolean }[];
  for (const store of registry) {
    for (const pattern of store.origins) {
      const origin = pattern.slice(0, -2);
      const location = { origin, pathname: "/checkout", href: `${origin}/checkout?state=private` };
      const calls: object[] = [];
      let navigate: (() => void) | undefined;
      let timer: (() => void) | undefined;
      runInNewContext(watcher, {
        location, window: { navigation: { addEventListener: (_event: string, cb: () => void) => { navigate = cb; } }, addEventListener: () => {} },
        chrome: { runtime: { onMessage: { addListener: () => {} }, sendMessage: async (message: { type: string }) => {
          calls.push(structuredClone(message));
          return message.type === "shopit:watch-policy" ? { paths: [{ pathname: store.pathname, pathPrefix: Boolean(store.pathPrefix) }] } : { watch: false };
        } } },
        setTimeout: (cb: () => void) => { timer = cb; return 1; }, clearTimeout: () => { timer = undefined; },
      });
      await setImmediate();
      assert.equal(timer, undefined);
      location.pathname = store.pathPrefix ? `${store.pathname.slice(0, -1)}-outside/order` : `${store.pathname}/extra`;
      navigate?.();
      assert.equal(timer, undefined);
      location.pathname = store.pathPrefix ? `${store.pathname}allowed-receipt` : store.pathname;
      location.href = `${origin}${location.pathname}?state=private`;
      navigate?.();
      (timer as (() => void) | undefined)?.();
      assert.deepEqual(calls, [{ type: "shopit:watch-policy" }, { type: "shopit:auto-detect" }]);
    }
  }
});

test("existing custom checkout observes later orders at the same address after its baseline", async () => {
  const calls: object[] = [];
  let onMutation: (() => void) | undefined;
  let stopped = false;
  const timers = new Map<number, () => void>();
  let timerId = 0;
  runInNewContext(watcher, {
    shopitAutoIgnoreInitialPage: true,
    location: { pathname: "/checkout", href: "https://shop.example.com/checkout" },
    document: { documentElement: {} },
    window: { navigation: { addEventListener() {} }, addEventListener() {} },
    MutationObserver: class {
      constructor(callback: () => void) { onMutation = callback; }
      observe() {}
      disconnect() { stopped = true; }
    },
    chrome: { runtime: { onMessage: { addListener() {} }, sendMessage: async (message: { type: string }) => {
      calls.push(structuredClone(message));
      return message.type === "shopit:watch-policy" ? { paths: [{ pathname: "/checkout", custom: true }] } : { watch: true, done: true };
    } } },
    setTimeout: (callback: () => void) => { timers.set(++timerId, callback); return timerId; },
    clearTimeout: (id: number) => timers.delete(id),
  });
  const next = async () => {
    const [id, callback] = timers.entries().next().value!;
    timers.delete(id);
    callback();
    await setImmediate();
  };
  await setImmediate();
  await next();
  assert.deepEqual(calls[1], { type: "shopit:auto-detect", baseline: true });
  assert.equal(stopped, false);
  onMutation?.();
  while (timers.size) await next();
  const sent = calls.length;
  onMutation?.();
  await next();
  assert.equal(calls.length, sent + 1);
  assert.deepEqual(calls.at(-1), { type: "shopit:auto-detect" });
  assert.equal(stopped, false);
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
    createAutoRuntime: () => ({}), RETRY_ALARM: "shopit-auto-retry",
    chrome: {
      runtime: {
        id: extensionId, getURL: (name: string) => `${extensionOrigin}/${name}`,
        onMessage: { addListener: (callback: Listener) => { internal = callback; } },
        onMessageExternal: { addListener: (callback: Listener) => { external = callback; } },
        onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} },
      },
      permissions: { onRemoved: { addListener: () => {} } }, alarms: { onAlarm: { addListener: () => {} } },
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

type Result = { ok?: boolean; connected?: boolean; stores?: string[]; pending?: number; watch?: boolean; done?: boolean; revoked?: boolean; last?: { state: string } };
type Auto = {
  startPairing(): Promise<Result>;
  verifyPairing(sender: Sender, nonce: string): Promise<Result>;
  acceptPairing(sender: Sender, nonce: string, token: string): Promise<Result>;
  setStore(id: string, enabled: boolean): Promise<Result>;
  addCustomStore(options: { completionUrl: string; paidText: string }): Promise<Result>;
  removeCustomStore(storeId: string): Promise<Result>;
  watchPolicy(sender: Sender): Promise<{ paths: { pathname: string; pathPrefix: boolean; custom: boolean }[] }>;
  detect(sender: Sender, options?: { baseline?: boolean }): Promise<Result>;
  status(): Promise<Result>;
  disconnect(): Promise<Result>;
  restore(): Promise<void>;
  flush(): Promise<void>;
};

function runtimeFixture() {
  const extensionId = "abcdefghijklmnopabcdefghijklmnop";
  const nonce = "2ede5c67-019f-4cb9-8a7a-450e3051d23a";
  const token = "a".repeat(43);
  const domain = "https://myfp.pineai.dev";
  const matchingOrigins = ["https://www.amazon.com/*", "https://amazon.com/*"];
  const origins = new Set([`${domain}/*`]);
  const calls: { url: string; init: RequestInit }[] = [];
  const url = "https://www.amazon.com/gp/buy/thankyou/handlers/display.html";
  const options = { status: 200, registered: [] as string[], trust: "", pairPage: "", now: 100000,
    timer: 0, currentTabUrl: url, modelCalls: 0, modelAvailable: true, modelResult: null as object | null, evidenceVersion: 1,
    directCustomOrder: false, orderNumber: "TEST-PAID" };
  const makeStore = () => {
    const values: Record<string, unknown> = {};
    return { values,
      get: async (key: string) => structuredClone({ [key]: values[key] }),
      set: async (entries: Record<string, unknown>) => { Object.assign(values, structuredClone(entries)); },
      remove: async (key: string) => { delete values[key]; },
    };
  };
  const content = { id: extensionId, frameId: 0, origin: new URL(url).origin, url, tab: { id: 1 }, documentId: "document-1", documentLifecycle: "active" };
  const order = { merchant: "Amazon.com", orderNumber: "TEST-PAID", purchasedOn: "2026-11-22", currency: "USD", total: "14.00", items: [{ name: "Tea", quantity: 1 }], cardLast4: "4712" };
  const browserSession = makeStore();
  const localStore = makeStore();
  const restart = () => runInNewContext(`${config}\n${stores}\n${runtime}\ncreateAutoRuntime()`, {
    URL, AbortSignal, TextEncoder, Date: { now: () => options.now }, crypto: { randomUUID: () => nonce, subtle: crypto.subtle },
    detectCompletedOrder: () => {},
    interpretShopitReceipt: async (_evidence: object, { startAttempt }: { startAttempt: () => Promise<boolean> }) => {
      if (!options.modelAvailable || !await startAttempt()) return null;
      options.modelCalls++;
      return options.modelResult;
    },
    fetch: async (url: URL, init: RequestInit) => {
      calls.push({ url: url.href, init });
      return new Response(JSON.stringify({ ok: true, duplicate: false }), { status: options.status });
    },
    chrome: {
      runtime: { id: extensionId },
      storage: {
        local: { ...localStore, async setAccessLevel({ accessLevel }: { accessLevel: string }) { options.trust = accessLevel; } },
        session: browserSession,
      },
      alarms: {
        create: async (_name: string, { when }: { when: number }) => { options.timer = when; },
        clear: async () => { options.timer = 0; },
      },
      permissions: {
        contains: async ({ origins: requested }: { origins: string[] }) => requested.every((pattern) => origins.has(pattern)),
        remove: async ({ origins: requested }: { origins: string[] }) => requested.forEach((pattern) => origins.delete(pattern)),
      },
      scripting: {
        getRegisteredContentScripts: async () => options.registered.length ? [{ matches: options.registered }] : [],
        registerContentScripts: async ([{ matches }]: { matches: string[] }[]) => { options.registered = [...matches]; },
        updateContentScripts: async ([{ matches }]: { matches: string[] }[]) => { options.registered = [...matches]; },
        unregisterContentScripts: async () => { options.registered = []; },
        executeScript: async ({ target, args }: { target: { documentIds: string[] }; args: [string, string | { custom?: boolean; label: string }] }) => {
          assert.equal(args[0], options.currentTabUrl);
          if (typeof args[1] === "string") assert.equal(args[1], "amazon-us");
          const result = typeof args[1] === "object" && args[1].custom && !options.directCustomOrder
            ? { ok: false, modelEvidence: { merchant: args[1].label, fields: [{ label: "total", text: `evidence-${options.evidenceVersion}` }], items: [] } }
            : { ok: true, order: { ...order, orderNumber: options.orderNumber,
              ...(typeof args[1] === "object" && { merchant: args[1].label }), email: "customer@example.com" } };
          return [{ frameId: 0, documentId: target.documentIds[0], result }];
        },
      },
      tabs: { get: async () => ({ url: options.currentTabUrl }), query: async () => [], create: async () => ({ id: 42 }),
        update: async (_id: number, data: { url: string }) => { options.pairPage = data.url; } },
    },
  }) as Auto;
  const api = restart();
  async function pair() {
    assert.equal((await api.startPairing()).ok, true);
    assert.equal(options.pairPage, `${domain}/app/purchases/connect?device=${extensionId}.${nonce}`);
    const page = { origin: domain, url: options.pairPage, tab: { id: 42 }, frameId: 0 };
    assert.equal((await api.verifyPairing({ ...page, tab: { id: 43 } }, nonce)).ok, false);
    assert.equal((await api.verifyPairing(page, nonce)).ok, true);
    assert.equal((await api.acceptPairing({ ...page, tab: { id: 43 } }, nonce, token)).ok, false);
    assert.equal((await api.acceptPairing({ ...page, frameId: 1 }, nonce, token)).ok, false);
    assert.equal((await api.acceptPairing(page, nonce, token)).ok, true);
    assert.equal((await api.verifyPairing(page, nonce)).ok, false);
    assert.equal((await api.acceptPairing(page, nonce, token)).ok, false);
  }
  async function turnOn() {
    for (const pattern of matchingOrigins) origins.add(pattern);
    assert.equal((await api.setStore("amazon-us", true)).ok, true);
  }
  return { api, restart, browserSession, origins, options, url, content, matchingOrigins, calls, order, token, pair, turnOn };
}

test("자동 저장은 브라우저 연결과 쇼핑몰 권한을 모두 확인하고 주문만 전송한다", async () => {
  const { api, options, url, content, matchingOrigins, calls, order, token, pair, turnOn } = runtimeFixture();
  assert.equal((await api.detect(content)).watch, false);
  await pair();
  assert.equal(options.trust, "TRUSTED_CONTEXTS");
  assert.equal((await api.setStore("amazon-us", true)).ok, false);
  await turnOn();
  assert.deepEqual(options.registered, [...matchingOrigins].sort());
  assert.equal((await api.detect({ ...content, frameId: 1 })).watch, false);
  assert.equal((await api.detect({ ...content, origin: "https://other.example" })).watch, false);
  const checkoutUrl = url.replace("thankyou", "checkout");
  options.currentTabUrl = checkoutUrl;
  assert.equal((await api.detect(content)).watch, false);
  options.currentTabUrl = url;
  assert.equal((await api.detect({ ...content, url: checkoutUrl })).done, true);
  await api.flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://myfp.pineai.dev/api/shopit/orders");
  assert.equal(calls[0].init.credentials, "omit");
  assert.equal(new Headers(calls[0].init.headers).get("Authorization"), `Bearer ${token}`);
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { order });
  assert.equal((await api.status()).pending, 0);
  assert.equal(Object.hasOwn(await api.status(), "token"), false);
  assert.equal((await api.disconnect()).revoked, true);
  assert.equal(calls.at(-1)?.init.method, "DELETE");
  assert.deepEqual(options.registered, []);
});

test("자동 저장 연결 오류는 재시도하고 쇼핑몰 권한을 회수하면 대기 주문도 전송하지 않는다", async () => {
  const { api, origins, options, content, matchingOrigins, calls, pair, turnOn } = runtimeFixture();
  await pair();
  await turnOn();
  options.status = 503;
  await api.detect(content);
  await api.flush();
  assert.equal((await api.status()).pending, 1);
  assert.equal(options.timer, options.now + 60000);
  options.status = 200;
  options.now += 61000;
  await api.flush();
  assert.equal((await api.status()).pending, 0);
  assert.equal(calls.length, 2);
  options.status = 503;
  options.orderNumber = "TEST-NEXT";
  await api.detect(content);
  await api.flush();
  for (const origin of matchingOrigins) origins.delete(origin);
  await api.restore();
  assert.equal((await api.status()).pending, 0);
  assert.deepEqual(options.registered, []);
  options.now += 61000;
  await api.flush();
  assert.equal(calls.length, 3);
});

test("새 상점 규칙은 승인한 호스트에서만 감시하고 동일한 로컬 AI 증거를 반복 처리하지 않는다", async () => {
  const { api, origins, options, content, calls, order, pair } = runtimeFixture();
  const origin = "https://checkout.example.com";
  const settings = { completionUrl: `${origin}/order/finished/*`, paidText: "Payment confirmed" };
  const current = { ...content, origin, url: `${origin}/checkout`, documentId: "custom-document" };
  await pair();
  assert.equal((await api.addCustomStore(settings)).ok, false);
  origins.add(`${origin}/*`);
  assert.equal((await api.addCustomStore(settings)).ok, true);
  assert.deepEqual(options.registered, [`${origin}/*`]);
  assert.deepEqual(structuredClone((await api.watchPolicy(current)).paths), [{ pathname: "/order/finished/", pathPrefix: true, custom: true }]);
  options.currentTabUrl = `${origin}/order/finished-outside/100`;
  assert.equal((await api.detect(current)).watch, false);
  options.currentTabUrl = `${origin}/order/finished/100`;
  assert.equal((await api.detect(current)).done, false);
  assert.equal((await api.detect(current)).done, false);
  assert.equal(options.modelCalls, 1);
  assert.equal((await api.status()).last?.state, "model-needed");
  assert.equal(calls.length, 0);
  options.modelResult = { ...order, merchant: "checkout.example.com" };
  options.evidenceVersion++;
  assert.equal((await api.detect(current)).done, true);
  await api.flush();
  assert.equal(options.modelCalls, 2);
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { order: { ...order, merchant: "checkout.example.com" } });
  assert.equal((await api.removeCustomStore("custom:checkout.example.com")).ok, true);
  assert.deepEqual(options.registered, []);
  assert.equal(origins.has(`${origin}/*`), false);
});

test("same-document order numbers advance at one URL and persist dedup across worker suspension", async () => {
  const { api, restart, browserSession, origins, options, content, calls, pair } = runtimeFixture();
  const origin = "https://checkout.example.com";
  const url = `${origin}/checkout`;
  const current = { ...content, origin, url, documentId: "my-retained-document" };
  await pair();
  origins.add(`${origin}/*`);
  assert.equal((await api.addCustomStore({ completionUrl: url, paidText: "Payment confirmed" })).ok, true);
  options.currentTabUrl = url;
  options.directCustomOrder = true;
  assert.equal((await api.detect(current, { baseline: true })).done, true);
  await api.detect(current);
  await api.flush();
  assert.equal(calls.length, 0);
  options.orderNumber = "NEW-ORDER-ONE";
  assert.equal((await api.detect(current)).done, true);
  await api.flush();
  assert.equal(calls.length, 1);
  const resumed = restart();
  assert.equal((await resumed.detect(current)).done, true);
  await resumed.flush();
  assert.equal(calls.length, 1);
  options.orderNumber = "NEW-ORDER-TWO";
  assert.equal((await resumed.detect(current)).done, true);
  await resumed.flush();
  assert.deepEqual(calls.map(({ init }) => JSON.parse(String(init.body)).order.orderNumber), ["NEW-ORDER-ONE", "NEW-ORDER-TWO"]);
  assert.doesNotMatch(JSON.stringify(browserSession.values), /TEST-PAID|NEW-ORDER|checkout\.example/);
});

test("model availability does not spend attempts and only evidence hashes survive worker suspension", async () => {
  const { api, restart, browserSession, origins, options, content, pair } = runtimeFixture();
  const origin = "https://checkout.example.com";
  const url = `${origin}/receipt/complete`;
  const current = { ...content, origin, url, documentId: "my-ai-document" };
  await pair();
  origins.add(`${origin}/*`);
  assert.equal((await api.addCustomStore({ completionUrl: url, paidText: "Payment confirmed" })).ok, true);
  options.currentTabUrl = url;
  options.modelAvailable = false;
  for (let i = 0; i < 4; i++) {
    options.evidenceVersion++;
    await api.detect(current);
  }
  assert.equal(options.modelCalls, 0);
  options.modelAvailable = true;
  await api.detect(current);
  assert.equal(options.modelCalls, 1);
  const resumed = restart();
  await resumed.detect(current);
  assert.equal(options.modelCalls, 1);
  for (let i = 0; i < 4; i++) {
    options.evidenceVersion++;
    await resumed.detect(current);
  }
  assert.equal(options.modelCalls, 3);
  assert.doesNotMatch(JSON.stringify(browserSession.values), /evidence-|checkout\.example/);
});
