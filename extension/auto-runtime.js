import { AUTO_ORDER_PATH, CONNECT_PATH, MYFP_ORIGIN, MYFP_PERMISSION } from "./config.js";
import { AUTO_STORES, createCustomStore, matchAutoStore } from "./auto-stores.js";
import { detectCompletedOrder } from "./auto-extractor.js";
import { interpretShopitReceipt } from "./local-order-ai.js";

const STATE = "shopit:auto";
const PAIR = "shopit:auto-pair";
const DOCUMENTS = "shopit:auto-documents";
const WATCHER = "shopit-auto-watch";
export const RETRY_ALARM = "shopit-auto-retry";
const NONCE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TOKEN = /^[\w-]{43}$/;
const QUEUE_TTL = 24 * 60 * 60 * 1000;
const QUEUE_CAPACITY = 30;
const STORE_CAPACITY = 30;
const DOCUMENT_CAPACITY = 64;
const SEEN_ORDER_CAPACITY = 32;
const MODEL_ATTEMPTS = 3;
const MINUTE = 60 * 1000;
const empty = () => ({ token: undefined, stores: [], customStores: [], queue: [], last: undefined });
const shop = (state, id) => AUTO_STORES.find((entry) => entry.id === id) ?? state.customStores.find((entry) => entry.id === id);
const activeOrigins = (state) => [...new Set(state.stores.flatMap((id) => shop(state, id)?.origins ?? []))];

function shopUrl(raw) {
  try { return new URL(raw); } catch { return undefined; }
}

async function fingerprint(input) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function text(value, max) {
  return typeof value === "string" && value.length > 0 && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value)
    ? value : undefined;
}

// Only normalized order fields leave the extraction code. Never retain DOM, browsing URLs or extra properties.
function purchase(value) {
  const merchant = text(value?.merchant, 120);
  const orderNumber = text(value?.orderNumber, 120);
  if (!merchant || !orderNumber || typeof value.purchasedOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.purchasedOn)
    || typeof value.currency !== "string" || !/^[A-Z]{3}$/.test(value.currency)
    || typeof value.total !== "string" || !/^\d{1,12}(?:\.\d{1,4})?$/.test(value.total)
    || !Array.isArray(value.items) || value.items.length < 1 || value.items.length > 50) return null;
  const amount = (input) => typeof input === "string" && /^\d{1,12}(?:\.\d{1,4})?$/.test(input) ? input : undefined;
  const items = value.items.map((item) => ({ name: text(item?.name, 200), quantity: item?.quantity, amount: amount(item?.amount) }));
  if (items.some(({ name, quantity }) => !name || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999)) return null;
  return { merchant, orderNumber, purchasedOn: value.purchasedOn, currency: value.currency, total: value.total, items,
    shipping: amount(value.shipping), discount: amount(value.discount), paymentMethod: text(value.paymentMethod, 80),
    cardIssuer: text(value.cardIssuer, 80), cardLast4: typeof value.cardLast4 === "string" && /^\d{4}$/.test(value.cardLast4) ? value.cardLast4 : undefined };
}

export function createAutoRuntime() {
  const storage = chrome.storage.local;
  const trusted = storage.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).then(() => true, () => false);
  let serial = Promise.resolve();

  function locked(action) {
    const work = serial.then(async () => {
      if (!await trusted) throw new Error("Trusted storage unavailable");
      return action();
    });
    serial = work.then(() => {}, () => {});
    return work;
  }

  const read = async () => ({ ...empty(), ...(await storage.get(STATE))[STATE] });
  const save = (state) => storage.set({ [STATE]: state });
  const has = (origins) => chrome.permissions.contains({ origins });

  async function reconcile(state) {
    const matches = state.token ? activeOrigins(state).sort() : [];
    const [existing] = await chrome.scripting.getRegisteredContentScripts({ ids: [WATCHER] });
    if (!matches.length) {
      if (existing) await chrome.scripting.unregisterContentScripts({ ids: [WATCHER] });
    } else if (!existing || JSON.stringify([...existing.matches].sort()) !== JSON.stringify(matches)) {
      const script = { id: WATCHER, matches, js: ["auto-watch.js"], allFrames: false, runAt: "document_idle", persistAcrossSessions: true };
      if (existing) await chrome.scripting.updateContentScripts([script]);
      else await chrome.scripting.registerContentScripts([script]);
    }
  }

  async function setAlarm(queue) {
    if (!queue.length) return void await chrome.alarms.clear(RETRY_ALARM);
    const when = Math.max(Date.now() + MINUTE, Math.min(...queue.map(({ nextAt }) => nextAt)));
    await chrome.alarms.create(RETRY_ALARM, { when });
  }

  async function restore() {
    await locked(async () => {
      let state = await read();
      if (state.token && !await has([MYFP_PERMISSION])) {
        state = { ...empty(), last: { state: "unlinked", at: Date.now() } };
      } else {
        const stores = [];
        for (const id of state.stores) if (shop(state, id) && await has(shop(state, id).origins)) stores.push(id);
        state = { ...state, stores, queue: state.queue.filter(({ storeId, expires }) => stores.includes(storeId) && expires > Date.now()) };
      }
      await save(state);
      await reconcile(state);
      await setAlarm(state.queue);
    });
  }

  function startPairing() {
    return locked(async () => {
      if (!await has([MYFP_PERMISSION])) return { ok: false };
      const nonce = crypto.randomUUID();
      const url = new URL(CONNECT_PATH, MYFP_ORIGIN);
      url.searchParams.set("device", `${chrome.runtime.id}.${nonce}`);
      const tab = await chrome.tabs.create({ url: "about:blank" });
      if (tab.id === undefined) return { ok: false };
      try {
        await chrome.storage.session.set({ [PAIR]: { nonce, tabId: tab.id, expires: Date.now() + 10 * MINUTE } });
        await chrome.tabs.update(tab.id, { url: url.href });
        return { ok: true };
      } catch {
        await chrome.storage.session.remove(PAIR);
        await chrome.tabs.remove(tab.id).catch(() => {});
        return { ok: false };
      }
    });
  }

  async function isPendingPairing(sender, nonce) {
    const url = shopUrl(sender.url);
    if (typeof nonce !== "string" || !NONCE.test(nonce) || sender.frameId !== 0
      || sender.origin !== MYFP_ORIGIN || url?.origin !== MYFP_ORIGIN || url.pathname !== CONNECT_PATH
      || url.searchParams.get("device") !== `${chrome.runtime.id}.${nonce}` || sender.tab?.id === undefined
      || !await has([MYFP_PERMISSION])) return false;
    const { [PAIR]: pending } = await chrome.storage.session.get(PAIR);
    return pending?.nonce === nonce && pending.tabId === sender.tab.id && pending.expires > Date.now();
  }

  function verifyPairing(sender, nonce) {
    return locked(async () => ({ ok: await isPendingPairing(sender, nonce) }));
  }

  function acceptPairing(sender, nonce, token) {
    return locked(async () => {
      if (typeof token !== "string" || !TOKEN.test(token) || !await isPendingPairing(sender, nonce)) return { ok: false };
      await chrome.storage.session.remove(PAIR);
      const previous = await read();
      const next = { ...empty(), token };
      await chrome.storage.session.remove(DOCUMENTS);
      await save(next);
      await reconcile(next);
      await setAlarm([]);
      if (previous.token && previous.token !== token) await revoke(previous.token);
      return { ok: true };
    });
  }

  function prunePair(tabId) {
    return locked(async () => {
      const { [PAIR]: pending } = await chrome.storage.session.get(PAIR);
      if (pending && (pending.tabId === tabId || pending.expires <= Date.now())) await chrome.storage.session.remove(PAIR);
    });
  }

  async function watchOpenTabs(store) {
    const tabs = await chrome.tabs.query({ url: store.origins });
    await Promise.allSettled(tabs.filter(({ id }) => id !== undefined).map(async ({ id }) => {
      const target = { tabId: id, frameIds: [0] };
      const refreshed = await chrome.tabs.sendMessage(id, { type: "shopit:refresh-watch-policy" }, { frameId: 0 }).catch(() => undefined);
      if (refreshed?.ok) return;
      await chrome.scripting.executeScript({ target, func: () => { globalThis.shopitAutoIgnoreInitialPage = true; } });
      await chrome.scripting.executeScript({ target, files: ["auto-watch.js"] });
    }));
  }

  async function setStore(storeId, enabled) {
    if (typeof enabled !== "boolean") return { ok: false };
    const result = await locked(async () => {
      const state = await read();
      const store = shop(state, storeId);
      if (!store) return { ok: false };
      if (!state.token || (enabled && !await has(store.origins))) return { ok: false };
      const stores = enabled ? [...new Set([...state.stores, storeId])] : state.stores.filter((id) => id !== storeId);
      const next = { ...state, stores, queue: enabled ? state.queue : state.queue.filter((entry) => entry.storeId !== storeId) };
      await reconcile(next);
      await save(next);
      if (!enabled) await forgetUnusedOrigins(store.origins, next);
      await setAlarm(next.queue);
      return { ok: true, store };
    });
    if (result.store) await watchOpenTabs(result.store).catch(() => {});
    return { ok: result.ok };
  }

  async function forgetUnusedOrigins(origins, state) {
    const retained = activeOrigins(state);
    const unused = origins.filter((origin) => origin !== MYFP_PERMISSION && !retained.includes(origin));
    if (unused.length) await chrome.permissions.remove({ origins: unused });
  }

  async function addCustomStore(settings) {
    const store = createCustomStore(settings);
    if (!store || store.origins.includes(MYFP_PERMISSION)) return { ok: false };
    const result = await locked(async () => {
      const state = await read();
      if (!state.token || !await has(store.origins)) return { ok: false };
      const previous = shop(state, store.id);
      if (!previous && state.customStores.length >= STORE_CAPACITY) return { ok: false, full: true };
      const customStores = [...state.customStores.filter(({ id }) => id !== store.id), store];
      const stores = [...new Set([...state.stores, store.id])];
      const queue = !previous || (previous.completionUrl === store.completionUrl && previous.paidText === store.paidText)
        ? state.queue : state.queue.filter((entry) => entry.storeId !== store.id);
      const next = { ...state, stores, customStores, queue };
      await reconcile(next);
      await save(next);
      await setAlarm(queue);
      return { ok: true };
    });
    if (result.ok) await watchOpenTabs(store).catch(() => {});
    return result;
  }

  async function removeCustomStore(storeId) {
    const result = await locked(async () => {
      const state = await read();
      const store = state.customStores.find(({ id }) => id === storeId);
      if (!store) return { ok: false };
      const next = { ...state, stores: state.stores.filter((id) => id !== storeId),
        customStores: state.customStores.filter(({ id }) => id !== storeId), queue: state.queue.filter((entry) => entry.storeId !== storeId) };
      await reconcile(next);
      await save(next);
      await forgetUnusedOrigins(store.origins, next);
      await setAlarm(next.queue);
      return { ok: true, store };
    });
    if (result.store) await watchOpenTabs(result.store).catch(() => {});
    return { ok: result.ok };
  }

  function status() {
    return locked(async () => {
      const state = await read();
      return { ok: true, connected: Boolean(state.token), stores: state.stores, customStores: state.customStores,
        pending: state.queue.length, last: state.last };
    });
  }

  function request(token, method, body) {
    return fetch(new URL(AUTO_ORDER_PATH, MYFP_ORIGIN), { method, credentials: "omit", cache: "no-store", redirect: "error",
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body, signal: AbortSignal.timeout(8000),
    });
  }

  async function revoke(token) {
    try {
      const res = await request(token, "DELETE");
      return res.ok || res.status === 401;
    } catch { return false; }
  }

  function disconnect() {
    return locked(async () => {
      const state = await read();
      await chrome.storage.session.remove(PAIR);
      await chrome.storage.session.remove(DOCUMENTS);
      await save(empty());
      await reconcile(empty());
      await setAlarm([]);
      const revoked = !state.token || await revoke(state.token);
      const origins = activeOrigins(state);
      if (origins.length) await chrome.permissions.remove({ origins });
      return { ok: true, revoked };
    });
  }

  async function flush() {
    await locked(async () => {
      const state = await read();
      if (!state.token || !await has([MYFP_PERMISSION])) return;
      const now = Date.now();
      const queue = [];
      let sent = 0;
      for (const entry of state.queue) {
        if (entry.expires <= now || !state.stores.includes(entry.storeId) || !await has([entry.origin])) continue;
        if (entry.nextAt > now || sent >= 4) { queue.push(entry); continue; }
        sent++;
        try {
          const reply = await request(state.token, "POST", JSON.stringify({ order: entry.order }));
          if (reply.status === 401) {
            const reset = { ...empty(), last: { state: "unlinked", at: now } };
            await save(reset);
            await reconcile(reset);
            await setAlarm([]);
            return;
          }
          if (reply.ok) {
            const response = await reply.json();
            if (response.ok !== true || typeof response.duplicate !== "boolean") throw new Error("Invalid response");
            state.last = { state: response.duplicate ? "duplicate" : "saved", at: now };
            continue;
          }
          if (reply.status >= 400 && reply.status < 500 && ![408, 425, 429].includes(reply.status)) {
            state.last = { state: "rejected", at: now };
            continue;
          }
        } catch {
          // Network failure or an interrupted response can be retried safely by the server's order key.
        }
        const attempts = entry.attempts + 1;
        queue.push({ ...entry, attempts, nextAt: now + MINUTE * Math.min(60, 2 ** (attempts - 1)) });
        state.last = { state: "pending", at: now };
      }
      await save({ ...state, queue });
      await setAlarm(queue);
    });
  }

  function senderContext(sender) {
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || typeof sender.documentId !== "string"
      || (sender.documentLifecycle && sender.documentLifecycle !== "active") || sender.tab?.id === undefined) return null;
    const url = shopUrl(sender.url);
    if (!url || sender.origin !== url.origin) return null;
    return { origin: `${url.origin}/*`, urlOrigin: url.origin, tabId: sender.tab.id, documentId: sender.documentId };
  }

  function approvedStores(state, context) {
    return state.stores.map((id) => shop(state, id)).filter((store) => store?.origins.includes(context.origin));
  }

  function watchPolicy(sender) {
    return locked(async () => {
      const context = senderContext(sender);
      const state = await read();
      if (!context || !state.token || !await has([context.origin])) return { paths: [] };
      return { paths: approvedStores(state, context).map(({ pathname, pathPrefix, custom }) => ({ pathname, pathPrefix: Boolean(pathPrefix), custom: Boolean(custom) })) };
    });
  }

  function storeForUrl(url, approved) {
    const selected = matchAutoStore(url.href, approved.filter(({ custom }) => custom));
    if (!selected || approved.some(({ id }) => id === selected.id)) return selected;
    return approved.find(({ custom, pathname, pathPrefix }) => custom
      && (pathPrefix ? url.pathname.startsWith(pathname) && url.pathname.length > pathname.length : url.pathname === pathname));
  }

  async function documentProgress(documentId) {
    const { [DOCUMENTS]: saved = [] } = await chrome.storage.session.get(DOCUMENTS);
    const entry = saved.find(({ id }) => id === documentId) ?? { id: documentId, orders: [], attempts: [] };
    const update = (changes) => chrome.storage.session.set({ [DOCUMENTS]: [
      ...saved.filter(({ id }) => id !== documentId).slice(-(DOCUMENT_CAPACITY - 1)), { ...entry, ...changes },
    ] });
    return { ...entry, update };
  }

  function canAttempt(progress, evidenceHash) {
    return evidenceHash !== progress.initialEvidence && !progress.attempts.includes(evidenceHash) && progress.attempts.length < MODEL_ATTEMPTS;
  }

  async function currentGrant(state, context, store, token) {
    const configured = shop(state, store.id);
    return state.token === token && configured && configured.completionUrl === store.completionUrl && configured.paidText === store.paidText
      && state.stores.includes(store.id) && await has([context.origin]);
  }

  async function detect(sender, { baseline = false } = {}) {
    const context = senderContext(sender);
    if (!context) return { watch: false };
    const extracted = await locked(async () => {
      const state = await read();
      const approved = approvedStores(state, context);
      if (!state.token || !approved.length || !await has([context.origin])) return null;
      // Chrome retains the original document URL in the sender after same-document history changes.
      const url = shopUrl((await chrome.tabs.get(context.tabId)).url);
      const store = url?.origin === context.urlOrigin && storeForUrl(url, approved);
      if (!store) return null;
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: context.tabId, documentIds: [context.documentId] },
        func: detectCompletedOrder, args: [url.href, store.custom ? store : store.id],
      });
      if (result?.frameId !== 0 || result?.documentId !== context.documentId) return null;
      return { result: result.result, store, token: state.token };
    });
    if (!extracted) return { watch: false };
    const { result, store, token } = extracted;
    const evidence = store.custom && result?.modelEvidence;
    const serializedEvidence = evidence && JSON.stringify(evidence);
    const evidenceHash = serializedEvidence && serializedEvidence.length <= 16000 ? await fingerprint(serializedEvidence) : null;
    let order = result?.ok ? purchase(result.order) : null;
    if (!order && evidenceHash && !baseline) {
      const eligible = await locked(async () => canAttempt(await documentProgress(context.documentId), evidenceHash));
      if (!eligible) return { watch: true, done: false };
      const startAttempt = () => locked(async () => {
        if (!await currentGrant(await read(), context, store, token)) return false;
        const progress = await documentProgress(context.documentId);
        if (!canAttempt(progress, evidenceHash)) return false;
        await progress.update({ attempts: [...progress.attempts, evidenceHash] });
        return true;
      });
      order = purchase(await interpretShopitReceipt(evidence, { startAttempt }).catch(() => null));
    }
    const key = order && JSON.stringify([store.id, order.merchant.toLowerCase(), order.orderNumber]);
    const orderHash = key && await fingerprint(key);
    const outcome = await locked(async () => {
      const state = await read();
      if (!await currentGrant(state, context, store, token)) return { watch: false };
      const now = Date.now();
      const progress = orderHash || baseline && evidenceHash ? await documentProgress(context.documentId) : null;
      if (!order) {
        if (baseline && evidenceHash) await progress.update({ initialEvidence: evidenceHash });
        else if (evidence && state.last?.state !== "model-needed") await save({ ...state, last: { state: "model-needed", at: now } });
        return { watch: true, done: false };
      }
      if (progress.orders.includes(orderHash)) return { watch: true, done: true };
      const markSeen = () => progress.update({ orders: [...progress.orders.slice(-(SEEN_ORDER_CAPACITY - 1)), orderHash] });
      if (baseline) {
        await markSeen();
        return { watch: true, done: true };
      }
      const queue = state.queue.filter(({ expires }) => expires > now);
      if (queue.some((entry) => entry.key === key)) {
        await markSeen();
        return { watch: true, done: true, flush: true };
      }
      if (queue.length >= QUEUE_CAPACITY) {
        await save({ ...state, queue, last: { state: "full", at: now } });
        return { watch: true, done: false, flush: true };
      }
      queue.push({ key, order, origin: context.origin, storeId: store.id, expires: now + QUEUE_TTL, attempts: 0, nextAt: now });
      await save({ ...state, queue });
      await markSeen();
      await setAlarm(queue);
      return { watch: true, done: true, flush: true };
    });
    if (outcome.flush) void flush().catch(() => {});
    return { watch: outcome.watch, done: outcome.done };
  }

  return { startPairing, verifyPairing, acceptPairing, prunePair, setStore, addCustomStore, removeCustomStore,
    status, disconnect, watchPolicy, detect, restore, flush };
}
