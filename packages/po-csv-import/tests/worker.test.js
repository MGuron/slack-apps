import test from "node:test";
import assert from "node:assert/strict";

import { parseCsv, normalizePrice, getShopifyProduct, getRevProduct } from "../src/index.js";

test("parses quoted and unquoted CSV rows", () => {
  assert.deepEqual(parseCsv('SKU,QTY\n"WCP-0063",2\nrev-21-2812,1'), [
    ["SKU", "QTY"],
    ["WCP-0063", "2"],
    ["rev-21-2812", "1"],
  ]);
});

test("normalizes vendor prices to cents", () => {
  assert.equal(normalizePrice("12.99"), 1299);
  assert.equal(normalizePrice("$12.99"), 1299);
});

test("exports worker product helpers", () => {
  assert.equal(typeof getShopifyProduct, "function");
  assert.equal(typeof getRevProduct, "function");
});
