import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createShopitToken, SHOPIT_UNPACKED_EXTENSION_ID, shopitBearerHash, shopitLabel, shopitReceiptHash, validShopitDevice } from "../src/lib/shopit/connection.ts";

test("shopit pairing is bound to the extension ID derived from the shipped public key", () => {
  const { key } = JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8"));
  const extensionId = createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 32)
    .replace(/[a-f0-9]/g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));
  const nonce = "11111111-2222-4333-8444-555555555555";
  const secondId = "a".repeat(32);
  assert.equal(extensionId, SHOPIT_UNPACKED_EXTENSION_ID);
  assert.equal(validShopitDevice(`${extensionId}.${nonce}`, ""), true);
  assert.equal(validShopitDevice(`${secondId}.${nonce}`, ""), false);
  assert.equal(validShopitDevice(`${secondId}.${nonce}`, secondId), true);
  assert.equal(validShopitDevice(`${extensionId}.bad`, ""), false);
});

test("automatic connections use hashed bearer tokens and user-provided browser aliases", () => {
  const pair = createShopitToken();
  assert.equal(pair.token.length, 43);
  assert.equal(shopitBearerHash(`Bearer ${pair.token}`), pair.hash);
  assert.equal(shopitBearerHash(pair.token), null);
  assert.equal(shopitLabel("  거실　Chrome  "), "거실 Chrome");
  assert.equal(shopitLabel("숫자 " + "12345678" + "9"), null);
});

test("receipt fingerprints follow the purchase uniqueness rule", () => {
  assert.equal(shopitReceiptHash("Example Store", "Example-1"), shopitReceiptHash("example store", "example-1"));
  assert.notEqual(shopitReceiptHash("Store A", "B-C"), shopitReceiptHash("Store A-B", "C"));
});
