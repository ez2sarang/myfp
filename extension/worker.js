import { CAPTURE_PATH, MYFP_ORIGIN } from "./config.js";

const DRAFT_TTL_MS = 15 * 60 * 1000;
const KEY_PREFIX = "purchase:";
const NONCE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const claimed = new Set();

async function removeDraftsFor(tabId) {
  const sessions = await chrome.storage.session.get(null);
  const expired = Object.entries(sessions)
    .filter(([key, draft]) => key.startsWith(KEY_PREFIX) && (draft.tabId === tabId || draft.expires <= Date.now()))
    .map(([key]) => key);
  if (expired.length) await chrome.storage.session.remove(expired);
}

async function openOrder(order) {
  const nonce = crypto.randomUUID();
  const key = KEY_PREFIX + nonce;
  const url = new URL(CAPTURE_PATH, MYFP_ORIGIN);
  url.searchParams.set("draft", `${chrome.runtime.id}.${nonce}`);

  await removeDraftsFor(undefined);
  const tab = await chrome.tabs.create({ url: "about:blank" });
  try {
    if (tab.id === undefined) return { ok: false };
    await chrome.storage.session.set({ [key]: { order, tabId: tab.id, expires: Date.now() + DRAFT_TTL_MS } });
    await chrome.tabs.update(tab.id, { url: url.href });
    return { ok: true };
  } catch {
    await chrome.storage.session.remove(key);
    if (tab.id !== undefined) await chrome.tabs.remove(tab.id).catch(() => {});
    return { ok: false };
  }
}

function isCapturePage(sender, nonce) {
  if (sender.origin !== MYFP_ORIGIN || sender.frameId !== 0 || sender.tab?.id === undefined || !sender.url) return false;
  const url = new URL(sender.url);
  return url.origin === MYFP_ORIGIN && url.pathname === CAPTURE_PATH
    && url.searchParams.get("draft") === `${chrome.runtime.id}.${nonce}`;
}

async function readOrder(sender, nonce) {
  const unavailable = { ok: false, error: "가져올 수 있는 주문이 없습니다. 확장 프로그램에서 다시 담아 주세요." };
  if (typeof nonce !== "string" || !NONCE.test(nonce) || !isCapturePage(sender, nonce) || claimed.has(nonce)) return unavailable;
  claimed.add(nonce);
  try {
    const key = KEY_PREFIX + nonce;
    const { [key]: draft } = await chrome.storage.session.get(key);
    if (!draft) return unavailable;
    if (draft.expires <= Date.now()) {
      await chrome.storage.session.remove(key);
      return unavailable;
    }
    if (draft.tabId !== sender.tab.id) return unavailable;
    await chrome.storage.session.remove(key);
    return { ok: true, order: draft.order };
  } finally {
    claimed.delete(nonce);
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type !== "myfp:open-order" || sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("popup.html")) return;
  openOrder(message.order).then(respond, () => respond({ ok: false }));
  return true;
});

chrome.runtime.onMessageExternal.addListener((message, sender, respond) => {
  if (message?.type !== "myfp:read-order") return;
  readOrder(sender, message.nonce).then(respond, () => respond({ ok: false, error: "주문 정보를 가져오지 못했습니다." }));
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void removeDraftsFor(tabId).catch(() => {});
});
