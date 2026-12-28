import test from "node:test";
import assert from "node:assert/strict";

import worker, { matchingEvents, outOfStockRows, webhookMessage } from "../src/index.js";

const sheet = [
  ["Item", "Num", "Link", "Needed By", "Category", "Status"],
  ["Gear", "1", "https://example.com/products/gear?variant=123", "", "", "Approved"],
  ["Bolt", "2", "https://example.com/products/bolt?variant=456", "", "", ""],
  ["Cable", "3", "https://example.com/products/cable?variant=789", "", "", "Out of Stock"],
  ["Ordered", "4", "https://example.com/products/ordered?variant=999", "", "", "Ordered"],
];

test("matches approved and blank Status column F rows and drops duplicate event IDs", () => {
  const payload = {
    version: 1,
    events: [
      { id: 1, variant: { id: 123 } },
      { id: 2, variant: { id: 456 } },
      { id: 3, variant: { id: 789 } },
      { id: 1, variant: { id: 123 } },
    ],
  };

  assert.deepEqual(
    matchingEvents(payload, sheet).map(([event, status]) => [event.id, status]),
    [[1, "Approved"], [2, "Blank"]],
  );
});

test("matches an out-of-stock event regardless of the row's prior status", () => {
  const payload = {
    version: 1,
    events: [
      { id: 1, type: "out_of_stock", variant: { id: 999 } },
      { id: 2, type: "restock", variant: { id: 999 } },
    ],
  };
  assert.deepEqual(
    matchingEvents(payload, sheet).map(([event, status]) => [event.id, status]),
    [[1, "Out of Stock"]],
  );
});

test("requires Status to be column F", () => {
  assert.throws(
    () => matchingEvents(
      { version: 1, events: [] },
      [["Item", "Num", "Link", "Needed By", "Status", "Category"]],
    ),
    /Status column must be column F/,
  );
});

test("finds out-of-stock rows regardless of their current status", () => {
  const payload = {
    version: 1,
    events: [
      { id: 1, type: "out_of_stock", variant: { id: 456 } },
      { id: 2, type: "out_of_stock", variant: { id: 999 } },
      { id: 3, type: "restock", variant: { id: 123 } },
      { id: 1, type: "out_of_stock", variant: { id: 456 } },
    ],
  };
  assert.deepEqual(outOfStockRows(payload, sheet), [3, 5]);
});

test("rejects unsupported payload versions", () => {
  assert.throws(
    () => matchingEvents({ version: 2, events: [] }, sheet),
    /version 1/,
  );
});

test("formats a Slack message with the matched status", () => {
  const event = {
    type: "price_change",
    url: "https://vendordiff.example/v/test",
    product: { title: "Gear" },
    variant: { title: "12T" },
    old_price_cents: 1000,
    price_cents: 1200,
  };
  assert.equal(
    webhookMessage([[event, "Approved"]], { SLACK_USERGROUP_ID: "S123" }),
    "PO stock status update <!subteam^S123>\n"
      + "• <https://vendordiff.example/v/test|Gear (12T)> — Approved — price change ($10.00 → $12.00)",
  );
});

test("health endpoint returns the expected JSON", async () => {
  const response = await worker.fetch(new Request("https://worker.example/health"), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("webhook accepts an unauthenticated VendorDiff plain-message test", async () => {
  const response = await worker.fetch(
    new Request("https://worker.example/webhook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        version: 1,
        message: "Webhook test",
        events: [],
      }),
    }),
    {},
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok", test: true });
});

test("webhook test route accepts a version 1 payload without a secret", async () => {
  const response = await worker.fetch(
    new Request("https://worker.example/webhook/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: 1, events: [] }),
    }),
    {},
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok", test: true });
});

test("webhook test route rejects an invalid payload", async () => {
  const response = await worker.fetch(
    new Request("https://worker.example/webhook/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: 2, events: [] }),
    }),
    {},
  );
  assert.equal(response.status, 400);
});

test("webhook reads the sheet and posts only matching events to Slack", async () => {
  const rsaKeys = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const privateKeyBytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", rsaKeys.privateKey));
  const privateKeyBase64 = btoa(String.fromCharCode(...privateKeyBytes));
  const privateKey = `-----BEGIN PRIVATE KEY-----\n${privateKeyBase64.match(/.{1,64}/g).join("\n")}\n-----END PRIVATE KEY-----`;
  const previousFetch = globalThis.fetch;
  let slackPayload;
  let sheetUpdate;

  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    if (url === "https://oauth2.googleapis.com/token") {
      return Response.json({ access_token: "google-test-token" });
    }
    if (url.endsWith("/values:batchUpdate")) {
      sheetUpdate = JSON.parse(init.body);
      return Response.json({ totalUpdatedRows: 2 });
    }
    if (url.startsWith("https://sheets.googleapis.com/")) {
      return Response.json({ values: sheet });
    }
    if (url === "https://slack.com/api/chat.postMessage") {
      slackPayload = JSON.parse(init.body);
      return Response.json({ ok: true });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  try {
    const response = await worker.fetch(
      new Request("https://worker.example/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          version: 1,
          events: [
            { id: 1, type: "restock", variant: { id: 123 }, product: { title: "Gear" } },
            { id: 2, type: "out_of_stock", variant: { id: 456 }, product: { title: "Bolt" } },
            { id: 3, type: "out_of_stock", variant: { id: 999 }, product: { title: "Ordered" } },
          ],
        }),
      }),
      {
        GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
          client_email: "worker@example.iam.gserviceaccount.com",
          private_key: privateKey,
        }),
        SLACK_BOT_TOKEN: "xoxb-test",
        SLACK_NOTIFICATION_CHANNEL_ID: "C123",
      },
    );

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok", matched_events: 3 });
    assert.equal(slackPayload.channel, "C123");
    assert.match(slackPayload.text, /Gear/);
    assert.match(slackPayload.text, /Approved/);
    assert.match(slackPayload.text, /Bolt/);
    assert.match(slackPayload.text, /Ordered/);
    assert.match(slackPayload.text, /Out of Stock/);
    assert.deepEqual(
      sheetUpdate.data.map(({ range, values }) => [range, values]),
      [
        ["'Purchase Order'!F3", [["Out of Stock"]]],
        ["'Purchase Order'!F5", [["Out of Stock"]]],
      ],
    );
  } finally {
    globalThis.fetch = previousFetch;
  }
});
