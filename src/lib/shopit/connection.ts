import { createHash, randomBytes } from "node:crypto";

export const SHOPIT_CONNECT_PATH = "/app/purchases/connect";
export const SHOPIT_MANAGE_PATH = "/app/purchases/connections";
export const SHOPIT_UNPACKED_EXTENSION_ID = "bcplfahgfcggoimpckabcgpohjmadjki";
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;
const DEVICE_FORMAT = /^[a-p]{32}\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export function validShopitDevice(value: unknown, configuredId = process.env.SHOPIT_EXTENSION_ID): value is string {
  const extensionId = configuredId?.trim() || SHOPIT_UNPACKED_EXTENSION_ID;
  return /^[a-p]{32}$/.test(extensionId) && typeof value === "string" && DEVICE_FORMAT.test(value) && value.startsWith(`${extensionId}.`);
}

export function shopitReceiptHash(merchant: string, orderNumber: string): string {
  return createHash("sha256").update(JSON.stringify([merchant.toLowerCase(), orderNumber.toLowerCase()]), "utf8").digest("hex");
}

export function shopitLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const label = value.trim().normalize("NFKC").replace(/\p{Zs}+/gu, " ");
  return /^[\p{L}\p{M}\p{N} _().·-]{1,40}$/u.test(label) && /\p{L}/u.test(label) && !/\d[\d -]{7,}\d/u.test(label) ? label : null;
}

function digest(token: string): string {
  return createHash("sha256").update(token, "ascii").digest("hex");
}

export function createShopitToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: digest(token) };
}

export function shopitBearerHash(header: string | null): string | null {
  const token = header?.startsWith("Bearer ") ? header.slice(7) : "";
  return TOKEN_FORMAT.test(token) ? digest(token) : null;
}
