import { MANUAL_PATH, MYFP_ORIGIN, PURCHASE_PATH } from "./config.js";
import { extractOrder } from "./extract-order.js";

const capture = document.getElementById("capture");
const status = document.getElementById("status");
document.getElementById("purchases").href = new URL(PURCHASE_PATH, MYFP_ORIGIN).href;
document.getElementById("manual").href = new URL(MANUAL_PATH, MYFP_ORIGIN).href;

capture.addEventListener("click", async () => {
  capture.disabled = true;
  status.textContent = "현재 탭의 주문 정보를 확인하고 있습니다…";
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined || !tab.url || !/^https?:/.test(tab.url)) {
      status.textContent = "일반 웹페이지의 주문상세 화면에서 다시 시도해 주세요.";
      return;
    }
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      func: extractOrder,
      args: [tab.url],
    });
    if (!result?.result?.ok) {
      status.textContent = result?.result?.error ?? "가져올 수 있는 주문이 없습니다. 직접 입력할 수 있습니다.";
      return;
    }
    const reply = await chrome.runtime.sendMessage({ type: "myfp:open-order", order: result.result.order });
    status.textContent = reply?.ok ? "myfp에서 주문을 확인해 주세요." : "myfp를 열지 못했습니다. 다시 시도해 주세요.";
  } catch {
    status.textContent = "이 탭을 읽을 수 없습니다. 주문상세 화면을 열거나 직접 입력해 주세요.";
  } finally {
    capture.disabled = false;
  }
});
