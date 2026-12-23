import test from "node:test";
import assert from "node:assert/strict";

import worker, { buildVendorCsv, buildVendorCsvWithLookups, quickOrderFilename, resolveSubmissionTarget, vendorUploadInstructions } from "../src/index.js";

const headers = ["Item", "Num", "Link", "Status", "Order date"];

test("quick-order filenames include a UTC timestamp", () => {
  assert.equal(
    quickOrderFilename("digikey", new Date("2026-12-23T09:08:07.006Z")),
    "digikey-quick-order-20261223T090807006Z.csv",
  );
});

test("vendor upload instructions show only that vendor's URL and AndyMark paste caveat", () => {
  assert.match(vendorUploadInstructions("wcp"), /https:\/\/wcproducts\.com\/apps\/quick-order/);
  assert.match(vendorUploadInstructions("digikey"), /https:\/\/www\.digikey\.com\/en\/mylists\//);
  assert.match(vendorUploadInstructions("mouser"), /https:\/\/www\.mouser\.com\/en\/price-availability\//);
  assert.match(vendorUploadInstructions("andymark"), /https:\/\/andymark\.com\/pages\/quick-order/);
  assert.match(vendorUploadInstructions("andymark"), /Paste the CSV contents/);
  assert.match(vendorUploadInstructions("andymark"), /do not download the file/);
  assert.equal(vendorUploadInstructions("other"), "Open the vendor's quick-order page and follow its upload instructions.");
});

test("DigiKey CSV uses the URL manufacturer part number and quantity", () => {
  const result = buildVendorCsv([
    headers,
    ["Connector", "4", "https://www.digikey.com/en/products/detail/example-inc/ABC-123/ABC-123-ND", "Approved", ""],
  ], "digikey");
  assert.deepEqual(result, { csv: '"ABC-123",4\r\n', count: 1 });
});

test("DigiKey extraction handles a numeric DigiKey catalog ID after the MPN", () => {
  const result = buildVendorCsv([
    headers,
    ["Connector", "4", "https://www.digikey.com/en/products/detail/example-inc/ABC-123/1234567", "Approved", ""],
  ], "digikey");
  assert.deepEqual(result, { csv: '"ABC-123",4\r\n', count: 1 });
});

test("DigiKey quick-order URL with query parameters matches and extracts the MPN", () => {
  const result = buildVendorCsv([
    headers,
    [
      "Black connector",
      "2",
      "https://www.digikey.com/en/products/detail/anderson-power-products-inc/5900-BK/10650563?utm_source=oemsecrets&utm_medium=aggregator&utm_campaign=buynow",
      "Approved",
      "",
    ],
  ], "digikey");
  assert.deepEqual(result, { csv: '"5900-BK",2\r\n', count: 1 });
});

test("vendor CSV includes only approved rows with no order date for the selected vendor", () => {
  const result = buildVendorCsv([
    headers,
    ["Approved WCP item", "2", "https://wcproducts.com/products/wcp-0063", "Approved", ""],
    ["Ordered WCP item", "1", "https://wcproducts.com/products/wcp-0100", "Approved", "2026-12-01"],
    ["Pending WCP item", "1", "https://wcproducts.com/products/wcp-0101", "Under Review", ""],
    ["Approved Mouser item", "3", "https://www.mouser.com/ProductDetail/Example/MPN-42?qs=abc", "Approved", ""],
  ], "wcp");
  assert.deepEqual(result, { csv: 'SKU,QTY\r\n"wcp-0063",2\r\n', count: 1 });
});

test("Mouser uses its product URL and AndyMark exports its selected Shopify variant SKU", async () => {
  const mouser = buildVendorCsv([
    headers,
    ["Resistor", "5", "https://www.mouser.com/ProductDetail/Example/RES-100?qs=abc", "Approved", ""],
  ], "mouser");
  const andymark = await buildVendorCsvWithLookups([
    headers,
    ["Gearbox", "1", "https://www.andymark.com/products/am-gearbox?variant=123", "Approved", ""],
  ], "andymark", async (url) => {
    assert.equal(url, "https://andymark.com/products/am-gearbox.js");
    return Response.json({ variants: [
      { id: 123, sku: "am-3101-4700" },
      { id: 456, sku: "am-3101-9999" },
    ] });
  });
  assert.equal(mouser.csv, '"RES-100",5\r\n');
  assert.equal(andymark.csv, "am-3101-4700 1\r\n");
});

test("AndyMark entries are comma-separated across lines with SKU and quantity space-separated", async () => {
  const result = await buildVendorCsvWithLookups([
    headers,
    ["Gearbox", "1", "https://www.andymark.com/products/am-gearbox?variant=123", "Approved", ""],
    ["Wheel", "4", "https://www.andymark.com/products/am-wheel?variant=456", "Approved", ""],
  ], "andymark", async (url) => {
    if (url.endsWith("am-gearbox.js")) {
      return Response.json({ variants: [{ id: 123, sku: "am-3101-4700" }] });
    }
    return Response.json({ variants: [{ id: 456, sku: "am-14U4" }] });
  });
  assert.equal(result.csv, "am-3101-4700 1,\r\nam-14U4 4\r\n");
});

test("invalid quantity or missing required headers fail closed", () => {
  assert.throws(() => buildVendorCsv([
    headers,
    ["Part", "1.5", "https://wcproducts.com/products/wcp-1", "Approved", ""],
  ], "wcp"), /positive whole number/);
  assert.throws(() => buildVendorCsv([["Link", "Status"]], "wcp"), /must contain/);
});

test("no-match errors explain how many approved and unordered rows were found", () => {
  assert.throws(() => buildVendorCsv([
    headers,
    ["Pending", "1", "https://www.digikey.com/en/products/detail/example-inc/ABC-123/1234567", "Under Review", ""],
    ["Already ordered", "2", "https://wcproducts.com/products/wcp-0063", "Approved", "2026-12-01"],
  ], "wcp"), /Found 1 Approved row\(s\), 0 with a blank Order date, and 0 with a matching vendor link/);
});

test("DM invocation always routes the CSV to that DM", () => {
  assert.deepEqual(
    resolveSubmissionTarget(JSON.stringify({ channel_id: "D12345", is_dm: true, user_id: "U123" }), "C-selected"),
    { channelId: "D12345", isDm: true, userId: "U123" },
  );
});

test("non-DM invocation may use the selected destination", () => {
  assert.deepEqual(
    resolveSubmissionTarget(JSON.stringify({ channel_id: "C-source", is_dm: false, user_id: "U123" }), "C-selected"),
    { channelId: "C-selected", isDm: false, userId: "U123" },
  );
});

test("health endpoint returns status without requiring credentials", async () => {
  const response = await worker.fetch(new Request("https://worker.example/health"), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("Slack endpoint rejects unsigned requests", async () => {
  const response = await worker.fetch(
    new Request("https://worker.example/slack/events", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "command=%2Fpo-quick-order",
    }),
    { SLACK_SIGNING_SECRET: "secret" },
    { waitUntil() {} },
  );
  assert.equal(response.status, 401);
});
