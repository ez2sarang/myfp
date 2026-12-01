export const MYFP_ORIGIN = "https://myfp.pineai.dev";
export const PURCHASE_PATH = "/app/purchases";
export const CAPTURE_PATH = `${PURCHASE_PATH}/capture`;
export const CONNECT_PATH = `${PURCHASE_PATH}/connect`;
export const MANUAL_PATH = `${PURCHASE_PATH}/new`;
export const AUTO_ORDER_PATH = "/api/shopit/orders";
export const MYFP_PERMISSION = `${new URL(MYFP_ORIGIN).protocol}//${new URL(MYFP_ORIGIN).hostname}/*`;
