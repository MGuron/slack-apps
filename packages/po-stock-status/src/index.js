import {
  batchUpdateGoogleSheet,
  GOOGLE_WORKSHEET_NAME,
  jsonResponse,
  postSlackMessage,
  readGoogleSheet,
  textResponse,
} from "../../shared-cloudflare-config.js";

const STATUS_COLUMN_INDEX = 5;
const STATUS_COLUMN_NAME = "F";
const LINK_HEADERS = new Set(["link", "url", "product link", "product url"]);

function findHeaderIndex(headers, names) {
  const matches = [];
  headers.forEach((value, index) => {
    if (names.has(String(value).trim().toLowerCase())) matches.push(index);
  });
  return matches.length === 1 ? matches[0] : -1;
}

function variantIdFromUrl(value) {
  try {
    const url = new URL(value);
    const queryVariantId = url.searchParams.get("variant");
    if (queryVariantId) return queryVariantId.trim();
    const pathSegments = url.pathname.split("/").filter(Boolean);
    return pathSegments.at(-1) || "";
  } catch {
    return String(value || "").trim();
  }
}

function sheetContext(payload, sheetValues) {
  if (!payload || payload.version !== 1 || !Array.isArray(payload.events)) {
    throw new TypeError("Payload must contain version 1 and an events array");
  }
  if (!Array.isArray(sheetValues) || sheetValues.length === 0) return null;

  const headers = sheetValues[0];
  const linkIndex = findHeaderIndex(headers, LINK_HEADERS);
  if (linkIndex < 0) {
    throw new Error("The spreadsheet must include one product URL column.");
  }
  if (String(headers[STATUS_COLUMN_INDEX] || "").trim().toLowerCase() !== "status") {
    throw new Error("The spreadsheet Status column must be column F.");
  }
  return { headers, linkIndex };
}

export function matchingEvents(payload, sheetValues) {
  const context = sheetContext(payload, sheetValues);
  if (!context) return [];

  const statusesByVariantId = new Map();
  for (const row of sheetValues.slice(1)) {
    const status = String(row[STATUS_COLUMN_INDEX] || "").trim();
    const variantId = variantIdFromUrl(String(row[context.linkIndex] || "").trim());
    if (variantId) statusesByVariantId.set(variantId, status || "Blank");
  }

  const seenIds = new Set();
  return payload.events.flatMap((event) => {
    if (event?.id != null) {
      const id = String(event.id);
      if (seenIds.has(id)) return [];
      seenIds.add(id);
    }
    const variantId = event?.variant?.id;
    if (variantId == null) return [];
    const status = statusesByVariantId.get(String(variantId));
    if (!status) return [];
    if (event.type === "out_of_stock") {
      return [[event, "Out of Stock"]];
    }
    return status === "Blank" || status.toLowerCase() === "approved"
      ? [[event, status]]
      : [];
  });
}

export function outOfStockRows(payload, sheetValues) {
  const context = sheetContext(payload, sheetValues);
  if (!context) return [];

  const seenIds = new Set();
  const outOfStockVariantIds = new Set();
  for (const event of payload.events) {
    if (event?.id != null) {
      const id = String(event.id);
      if (seenIds.has(id)) continue;
      seenIds.add(id);
    }
    if (event?.type === "out_of_stock" && event?.variant?.id != null) {
      outOfStockVariantIds.add(String(event.variant.id));
    }
  }

  const rowNumbers = [];
  for (let index = 1; index < sheetValues.length; index += 1) {
    const row = sheetValues[index] || [];
    const variantId = variantIdFromUrl(String(row[context.linkIndex] || "").trim());
    const status = String(row[STATUS_COLUMN_INDEX] || "").trim();
    if (
      outOfStockVariantIds.has(variantId)
      && status.toLowerCase() !== "out of stock"
    ) {
      rowNumbers.push(index + 1);
    }
  }
  return rowNumbers;
}

function formatPrice(cents) {
  if (!Number.isFinite(cents)) return "";
  return `$${(cents / 100).toFixed(2)}`;
}

export function webhookMessage(matches, env) {
  const mention = env.SLACK_USERGROUP_ID?.trim()
    ? ` <!subteam^${env.SLACK_USERGROUP_ID.trim()}>`
    : "";
  const lines = matches.map(([event, status]) => {
    const title = event.product?.title || "Product";
    const variantTitle = event.variant?.title ? ` (${event.variant.title})` : "";
    const label = `${title}${variantTitle}`;
    const item = event.url ? `<${event.url}|${label}>` : label;
    const change = event.type ? ` — ${event.type.replaceAll("_", " ")}` : "";
    const oldPrice = event.old_price_cents;
    const price = event.price_cents;
    const priceChange = event.type === "price_change"
      && Number.isFinite(oldPrice)
      && Number.isFinite(price)
      ? ` (${formatPrice(oldPrice)} → ${formatPrice(price)})`
      : "";
    return `• ${item} — ${status}${change}${priceChange}`;
  });
  return `PO stock status update${mention}\n${lines.join("\n")}`;
}

async function sendSlackMessage(env, text) {
  const channel = env.SLACK_NOTIFICATION_CHANNEL_ID?.trim();
  if (!channel) {
    throw new Error("SLACK_NOTIFICATION_CHANNEL_ID is not configured");
  }
  await postSlackMessage(env, {
    channel,
    text,
    unfurl_links: false,
  });
}

async function markOutOfStock(env, rowNumbers) {
  if (!rowNumbers.length) return;
  const worksheet = GOOGLE_WORKSHEET_NAME.replace(/'/g, "''");
  await batchUpdateGoogleSheet(env, rowNumbers.map((rowNumber) => ({
    range: `'${worksheet}'!${STATUS_COLUMN_NAME}${rowNumber}`,
    values: [["Out of Stock"]],
  })));
}

async function handleWebhook(request, env) {
  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload" }, 400);
  }
  if (!payload || payload.version !== 1 || !Array.isArray(payload.events)) {
    return jsonResponse({ error: "Payload must contain version 1 and an events array" }, 400);
  }
  const isPlainMessageTest = payload.events.length === 0
    && typeof payload.message === "string"
    && payload.message.trim().length > 0;
  if (isPlainMessageTest) {
    return jsonResponse({ status: "ok", test: true });
  }

  try {
    const sheetValues = await readGoogleSheet(env);
    const matches = matchingEvents(payload, sheetValues);
    await markOutOfStock(env, outOfStockRows(payload, sheetValues));
    if (matches.length) {
      await sendSlackMessage(env, webhookMessage(matches, env));
    }
    return jsonResponse({ status: "ok", matched_events: matches.length });
  } catch (error) {
    console.error("PO stock status webhook processing failed", error);
    return jsonResponse({ error: "Unable to process webhook" }, 500);
  }
}

async function handleWebhookTest(request) {
  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload" }, 400);
  }
  if (!payload || payload.version !== 1 || !Array.isArray(payload.events)) {
    return jsonResponse({ error: "Payload must contain version 1 and an events array" }, 400);
  }
  return jsonResponse({ status: "ok", test: true });
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    if (request.method === "GET" && path === "/health") {
      return jsonResponse({ status: "ok" });
    }
    if (request.method === "GET" && path === "/") {
      return textResponse("PO stock status app ready");
    }
    if (request.method === "POST" && path === "/webhook") {
      return handleWebhook(request, env);
    }
    if (request.method === "POST" && path === "/webhook/test") {
      return handleWebhookTest(request);
    }
    return textResponse("Not Found", 404);
  },
};
