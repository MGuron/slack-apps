import test from "node:test";
import assert from "node:assert/strict";

import { parseCsv, normalizePrice, priceToDollars, getShopifyProduct, getRevProduct } from "../src/index.js";
import { PO_SHEET_HEADERS } from "../../shared-cloudflare-config.js";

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

test("confirms CSV and multi-import apps share canonical PO headers", () => {
  assert.deepEqual(PO_SHEET_HEADERS, [
    "Item",
    "Num",
    "Link",
    "Needed By",
    "Category",
    "Status",
    "Requested By",
    "Approver",
    "Order date",
    "Arrive by",
    "Location",
    "Per",
    "Shipping",
    "Total",
    "Point of contact",
    "Notes",
    "Requested On",
  ]);
});

test("uses the canonical PO spreadsheet headers", () => {
  assert.ok(PO_SHEET_HEADERS.includes("Item"));
  assert.ok(PO_SHEET_HEADERS.includes("Per"));
  assert.equal(PO_SHEET_HEADERS.includes("Price"), false);
});

test("converts cents to dollars without changing decimal dollar prices", () => {
  assert.equal(priceToDollars("999"), "9.99");
  assert.equal(priceToDollars("1299"), "12.99");
  assert.equal(priceToDollars("9.99"), "9.99");
  assert.equal(priceToDollars("$12.99"), "12.99");
});
