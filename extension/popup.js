import { MANUAL_PATH, MYFP_ORIGIN, MYFP_PERMISSION, PURCHASE_PATH } from "./config.js";
import { extractOrder } from "./extract-order.js";
import { AUTO_STORES, createCustomStore } from "./auto-stores.js";
import { prepareShopitOrderAI } from "./local-order-ai.js";

const capture = document.getElementById("capture");
const manualStatus = document.getElementById("manual-status");
const notice = document.getElementById("notice");
const status = document.getElementById("status");
const connect = document.getElementById("connect");
const disconnect = document.getElementById("disconnect");
const connection = document.getElementById("connection");
const stores = document.getElementById("stores");
const list = document.getElementById("store-options");
const custom = document.getElementById("custom-settings");
const customForm = document.getElementById("custom-store-form");
const addCustom = document.getElementById("custom-add");
const prepareAI = document.getElementById("prepare-order-ai");
const rows = new Map();
document.getElementById("purchases").href = new URL(PURCHASE_PATH, MYFP_ORIGIN).href;
document.getElementById("manual").href = new URL(MANUAL_PATH, MYFP_ORIGIN).href;

const messages = {
  saved: "최근 결제 완료 주문을 저장했습니다.",
  duplicate: "이미 저장된 주문을 확인했습니다.",
  unlinked: "계정 연결이 만료되었거나 해제되었습니다. 다시 연결해 주세요.",
  rejected: "최근 주문의 정보를 확인할 수 없어 저장하지 않았습니다.",
  full: "저장 대기 목록이 꽉 찼습니다. 연결 상태를 확인해 주세요.",
  "model-needed": "완료 화면에서 저장할 주문 정보를 확인하지 못했습니다. 브라우저 AI를 준비하거나 수동 등록을 이용해 주세요.",
};

function send(type, details = {}) {
  return chrome.runtime.sendMessage({ type, ...details });
}

async function refresh() {
  const current = await send("shopit:auto-status");
  if (!current?.ok) {
    status.textContent = "자동 저장 상태를 확인하지 못했습니다.";
    return;
  }
  connect.hidden = current.connected;
  connection.hidden = !current.connected;
  disconnect.hidden = !current.connected;
  stores.hidden = !current.connected;
  custom.hidden = !current.connected;
  status.textContent = current.pending
    ? `자동 저장 대기 ${current.pending}건 · 연결되면 다시 보냅니다.`
    : messages[current.last?.state] ?? "";
  const available = [...AUTO_STORES, ...(current.customStores ?? [])];
  for (const [id, row] of rows) {
    if (available.some((store) => store.id === id)) continue;
    row.row.remove();
    rows.delete(id);
  }
  for (const store of available) {
    const { id } = store;
    const { button, path } = rows.get(id) ?? createStoreRow(store);
    const enabled = current.stores.includes(id);
    button.textContent = enabled ? "자동 저장 끄기" : "자동 저장 켜기";
    button.setAttribute("aria-pressed", String(enabled));
    if (path) path.textContent = store.completionUrl;
  }
}

function createStoreRow({ id, label, origins, custom }) {
  const row = document.createElement("div");
  row.className = "store-row";
  const details = document.createElement("div");
  const name = document.createElement("span");
  name.textContent = label;
  details.append(name);
  const path = custom ? document.createElement("span") : null;
  if (path) {
    path.className = "store-path";
    details.append(path);
  }
  const actions = document.createElement("div");
  actions.className = "store-actions";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary";
  button.setAttribute("aria-label", `${label} 자동 저장`);
  button.setAttribute("aria-pressed", "false");
  button.textContent = "자동 저장 켜기";
  actions.append(button);
  if (custom) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "link-button";
    remove.textContent = "삭제";
    remove.setAttribute("aria-label", `${label} 설정 삭제`);
    remove.addEventListener("click", async () => {
      remove.disabled = true;
      notice.textContent = "";
      try {
        const result = await send("shopit:remove-custom-store", { storeId: id });
        if (!result?.ok) notice.textContent = "쇼핑몰 설정을 삭제하지 못했습니다.";
        await refresh();
      } catch {
        notice.textContent = "쇼핑몰 설정을 삭제하지 못했습니다.";
      } finally {
        remove.disabled = false;
      }
    });
    actions.append(remove);
  }
  row.append(details, actions);
  list.append(row);
  button.addEventListener("click", async () => {
    button.disabled = true;
    notice.textContent = "";
    const enabled = button.getAttribute("aria-pressed") !== "true";
    try {
      if (enabled && !await chrome.permissions.request({ origins })) {
        notice.textContent = "쇼핑몰 접근 권한을 허용하면 자동 저장이 켜집니다.";
        return;
      }
      const result = await send("shopit:set-store", { storeId: id, enabled });
      if (!result?.ok) notice.textContent = "쇼핑몰 설정을 바꾸지 못했습니다. 계정 연결 상태를 확인해 주세요.";
      await refresh();
    } catch {
      notice.textContent = "쇼핑몰 설정을 바꾸지 못했습니다.";
    } finally {
      button.disabled = false;
    }
  });
  const entry = { row, button, path };
  rows.set(id, entry);
  return entry;
}

customForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const completionUrl = document.getElementById("custom-completion-url").value;
  const paidText = document.getElementById("custom-paid-text").value;
  const store = createCustomStore({ completionUrl, paidText });
  if (!store || store.origins.includes(MYFP_PERMISSION)) {
    notice.textContent = "HTTPS 쇼핑몰의 결제 완료 주소와 화면에 표시되는 완료 문구를 확인해 주세요.";
    return;
  }
  addCustom.disabled = true;
  notice.textContent = "";
  try {
    if (!await chrome.permissions.request({ origins: store.origins })) {
      notice.textContent = "이 쇼핑몰의 권한을 허용하면 자동 저장이 켜집니다.";
      return;
    }
    const result = await send("shopit:add-custom-store", { settings: { completionUrl: store.completionUrl, paidText: store.paidText } });
    if (result?.ok) {
      notice.textContent = `${store.label}의 결제 완료 주문 자동 저장을 켰습니다.`;
      customForm.reset();
    } else {
      notice.textContent = result?.full ? "추가한 쇼핑몰이 30개입니다. 기존 설정을 삭제한 뒤 추가해 주세요." : "쇼핑몰을 추가하지 못했습니다.";
    }
    await refresh();
  } catch {
    notice.textContent = "쇼핑몰을 추가하지 못했습니다.";
  } finally {
    addCustom.disabled = false;
  }
});

prepareAI.addEventListener("click", async () => {
  prepareAI.disabled = true;
  notice.textContent = "브라우저 AI 준비 중…";
  try {
    notice.textContent = await prepareShopitOrderAI()
      ? "브라우저 AI 준비가 끝났습니다. 이후 결제 완료 화면의 읽기 어려운 항목을 기기에서 읽습니다."
      : "이 브라우저에서 AI 모델을 준비하지 못했습니다. 쇼핑몰 규칙에 맞는 주문은 계속 자동 저장됩니다.";
  } catch {
    notice.textContent = "브라우저 AI 준비를 완료하지 못했습니다.";
  } finally {
    prepareAI.disabled = false;
  }
});

connect.addEventListener("click", async () => {
  connect.disabled = true;
  notice.textContent = "";
  try {
    if (!await chrome.permissions.request({ origins: [MYFP_PERMISSION] })) {
      notice.textContent = "myfp 접근 권한을 허용해야 계정을 연결할 수 있습니다.";
      return;
    }
    const reply = await send("shopit:start-pairing");
    notice.textContent = reply?.ok ? "열린 myfp 화면에서 연결을 완료해 주세요." : "myfp 연결 화면을 열지 못했습니다.";
  } catch {
    notice.textContent = "myfp 연결 화면을 열지 못했습니다.";
  } finally {
    connect.disabled = false;
  }
});

disconnect.addEventListener("click", async () => {
  disconnect.disabled = true;
  notice.textContent = "";
  try {
    const reply = await send("shopit:auto-disconnect");
    notice.textContent = !reply?.ok ? "연결을 끊지 못했습니다. 다시 시도해 주세요."
      : reply.revoked ? "자동 저장을 중지했습니다." : "이 브라우저의 자동 저장을 중지했습니다. myfp의 연결 관리에서 서버 연결도 확인해 주세요.";
    await refresh();
  } catch {
    notice.textContent = "연결 상태를 확인하지 못했습니다.";
  } finally {
    disconnect.disabled = false;
  }
});

function refreshStatus() {
  void refresh().catch(() => { status.textContent = "자동 저장 상태를 확인하지 못했습니다."; });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes["shopit:auto"]) refreshStatus();
});
refreshStatus();

capture.addEventListener("click", async () => {
  capture.disabled = true;
  manualStatus.textContent = "현재 탭의 주문 정보를 확인하고 있습니다…";
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined || !tab.url || !/^https?:/.test(tab.url)) {
      manualStatus.textContent = "일반 웹페이지의 주문상세 화면에서 다시 시도해 주세요.";
      return;
    }
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      func: extractOrder,
      args: [tab.url],
    });
    if (!result?.result?.ok) {
      manualStatus.textContent = result?.result?.error ?? "가져올 수 있는 주문이 없습니다. 직접 입력할 수 있습니다.";
      return;
    }
    const reply = await chrome.runtime.sendMessage({ type: "myfp:open-order", order: result.result.order });
    manualStatus.textContent = reply?.ok ? "myfp에서 주문을 확인해 주세요." : "myfp를 열지 못했습니다. 다시 시도해 주세요.";
  } catch {
    manualStatus.textContent = "이 탭을 읽을 수 없습니다. 주문상세 화면을 열거나 직접 입력해 주세요.";
  } finally {
    capture.disabled = false;
  }
});
