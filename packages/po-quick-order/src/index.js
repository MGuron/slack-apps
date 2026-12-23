import { GOOGLE_SHEET_ID, GOOGLE_WORKSHEET_NAME } from "../../shared-cloudflare-config.js";

const VENDORS = {
  digikey: { label: "DigiKey" },
  mouser: { label: "Mouser" },
  wcp: { label: "WestCoastProducts" },
  andymark: { label: "AndyMark" },
};

const VENDOR_OPTIONS = Object.entries(VENDORS).map(([value, vendor]) => ({
  text: { type: "plain_text", text: vendor.label },
  value,
}));

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function textResponse(text, status = 200) {
  return new Response(text, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

function constantTimeEqual(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

function base64UrlEncode(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function pemToArrayBuffer(pem) {
  const encoded = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

async function createGoogleAccessToken(credentials) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64UrlEncode(JSON.stringify({
    iss: credentials.client_email,
    scope: "https://www.googleapis.com/auth/spreadsheets.readonly",
    aud: credentials.token_uri || "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const unsignedToken = `${header}.${claims}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(credentials.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsignedToken),
  );
  const tokenUrl = credentials.token_uri || "https://oauth2.googleapis.com/token";
  const response = await fetch(tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsignedToken}.${base64UrlEncode(new Uint8Array(signature))}`,
    }),
  });
  const result = await response.json();
  if (!response.ok || !result.access_token) {
    throw new Error(`Google token request failed: ${result.error_description || result.error || response.status}`);
  }
  return result.access_token;
}

async function readSheet(env) {
  if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) throw new Error("Google Sheets credentials are not configured");
  const credentials = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const token = await createGoogleAccessToken(credentials);
  const range = encodeURIComponent(`'${GOOGLE_WORKSHEET_NAME.replace(/'/g, "''")}'`);
  const endpoint = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(GOOGLE_SHEET_ID)}/values/${range}`;
  const response = await fetch(endpoint, { headers: { authorization: `Bearer ${token}` } });
  const result = await response.json();
  if (!response.ok) throw new Error(`Google Sheets request failed: ${result.error?.message || response.status}`);
  return result.values || [];
}

function headerIndex(headers, aliases) {
  const matches = [];
  headers.forEach((value, index) => {
    const normalized = String(value).trim().toLowerCase();
    if (aliases.includes(normalized)) matches.push(index);
  });
  return matches.length === 1 ? matches[0] : -1;
}

function decodePathSegment(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isVendorHost(hostname, vendor) {
  const host = hostname.toLowerCase();
  if (vendor === "digikey") return /(^|\.)digikey\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(host);
  if (vendor === "mouser") return /(^|\.)mouser\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(host);
  if (vendor === "wcp") return host === "wcproducts.com" || host.endsWith(".wcproducts.com")
    || host === "westcoastproducts.com" || host.endsWith(".westcoastproducts.com");
  if (vendor === "andymark") return host === "andymark.com" || host.endsWith(".andymark.com");
  return false;
}

function partNumberFromUrl(rawUrl, vendor) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("product link is not a valid URL");
  }
  if (!isVendorHost(url.hostname, vendor)) return "";
  const segments = url.pathname.split("/").filter(Boolean).map(decodePathSegment);
  if (vendor === "digikey") {
    const detailIndex = segments.findIndex((segment) => segment.toLowerCase() === "detail");
    const candidates = detailIndex >= 0 ? segments.slice(detailIndex + 1) : segments;
    while (candidates.length && /^\d+$/.test(candidates.at(-1))) candidates.pop();
    const partNumber = candidates.length >= 2 ? candidates[1] : candidates.at(-1) || "";
    return partNumber.toLowerCase() === "detail" ? "" : partNumber;
  }
  if (vendor === "mouser") {
    const detailIndex = segments.findIndex((segment) => segment.toLowerCase() === "productdetail");
    const candidates = detailIndex >= 0 ? segments.slice(detailIndex + 1) : segments;
    return candidates.at(-1) || "";
  }
  const productsIndex = segments.findIndex((segment) => segment.toLowerCase() === "products");
  return productsIndex >= 0 ? segments[productsIndex + 1] || "" : "";
}

function csvField(value) {
  const text = String(value);
  if (/^[=+@\-]/.test(text)) throw new Error("order identifier contains an unsafe spreadsheet formula prefix");
  return `"${text.replace(/"/g, '""')}"`;
}

export function buildVendorCsv(sheetValues, vendor) {
  if (!Object.hasOwn(VENDORS, vendor)) throw new Error("Select a supported vendor.");
  if (!Array.isArray(sheetValues) || sheetValues.length < 1) {
    throw new Error("The PO spreadsheet is empty.");
  }
  const headers = sheetValues[0];
  const linkIndex = headerIndex(headers, ["link", "url", "product link", "product url"]);
  const statusIndex = headerIndex(headers, ["status"]);
  const quantityIndex = headerIndex(headers, ["num", "quantity", "qty"]);
  const orderDateIndex = headerIndex(headers, ["order date", "order_date", "orderdate"]);
  const itemIndex = headerIndex(headers, ["item", "name", "description"]);
  const andymarkSkuIndex = headerIndex(headers, ["__andymark shopify sku"]);
  if ([linkIndex, statusIndex, quantityIndex, orderDateIndex].some((index) => index < 0)) {
    throw new Error("The spreadsheet must contain one Link, Status, Num, and Order date column.");
  }

  const output = [];
  let approvedCount = 0;
  let unorderedCount = 0;
  let vendorCount = 0;
  for (let index = 1; index < sheetValues.length; index += 1) {
    const row = sheetValues[index] || [];
    if (String(row[statusIndex] || "").trim().toLowerCase() !== "approved") continue;
    approvedCount += 1;
    if (String(row[orderDateIndex] || "").trim()) continue;
    unorderedCount += 1;
    const link = String(row[linkIndex] || "").trim();
    let url;
    try {
      url = new URL(link);
    } catch {
      continue;
    }
    if (!isVendorHost(url.hostname, vendor)) continue;
    vendorCount += 1;

    const partNumber = vendor === "andymark" && andymarkSkuIndex >= 0
      ? String(row[andymarkSkuIndex] || "").trim()
      : partNumberFromUrl(link, vendor);
    const label = itemIndex >= 0 ? String(row[itemIndex] || `row ${index + 1}`) : `row ${index + 1}`;
    if (!partNumber) {
      throw new Error(`Could not determine a ${VENDORS[vendor].label} part number from the link for ${label}.`);
    }
    const quantity = Number(String(row[quantityIndex] || "").trim());
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new Error(`Quantity for ${label} must be a positive whole number.`);
    }
    output.push(vendor === "andymark"
      ? `${partNumber} ${quantity}`
      : `${csvField(partNumber)},${quantity}`);
  }
  if (!output.length) {
    throw new Error(
      `No matching ${VENDORS[vendor].label} items. Found ${approvedCount} Approved row(s), `
      + `${unorderedCount} with a blank Order date, and ${vendorCount} with a matching vendor link.`,
    );
  }
  const header = vendor === "wcp" ? "SKU,QTY\r\n" : "";
  const itemSeparator = vendor === "andymark" ? ",\r\n" : "\r\n";
  return { csv: `${header}${output.join(itemSeparator)}\r\n`, count: output.length };
}

async function lookupAndyMarkSku(rawUrl, fetcher) {
  const productUrl = new URL(rawUrl);
  const handle = partNumberFromUrl(rawUrl, "andymark");
  if (!handle) throw new Error("Could not find the AndyMark Shopify product handle in the product link.");
  const endpoint = `https://andymark.com/products/${encodeURIComponent(handle)}.js`;
  const response = await fetcher(endpoint, { headers: { "user-agent": "Mozilla/5.0" } });
  if (!response.ok) throw new Error(`AndyMark product lookup failed (${response.status}) for ${handle}.`);
  const product = await response.json();
  const variants = Array.isArray(product.variants) ? product.variants : [];
  const variantId = productUrl.searchParams.get("variant");
  const variant = (variantId && variants.find((entry) => String(entry.id) === variantId))
    || variants.find((entry) => String(entry.sku || "").trim());
  const sku = String(variant?.sku || "").trim();
  if (!sku) throw new Error(`Could not find an AndyMark Shopify SKU for ${handle}.`);
  return sku;
}

export async function buildVendorCsvWithLookups(sheetValues, vendor, fetcher = fetch) {
  if (vendor !== "andymark") return buildVendorCsv(sheetValues, vendor);
  if (!Array.isArray(sheetValues) || !sheetValues.length) return buildVendorCsv(sheetValues, vendor);
  const headers = sheetValues[0];
  const linkIndex = headerIndex(headers, ["link", "url", "product link", "product url"]);
  const statusIndex = headerIndex(headers, ["status"]);
  const orderDateIndex = headerIndex(headers, ["order date", "order_date", "orderdate"]);
  if ([linkIndex, statusIndex, orderDateIndex].some((index) => index < 0)) {
    return buildVendorCsv(sheetValues, vendor);
  }

  const skuByLink = new Map();
  for (const row of sheetValues.slice(1)) {
    if (String(row[statusIndex] || "").trim().toLowerCase() !== "approved") continue;
    if (String(row[orderDateIndex] || "").trim()) continue;
    const link = String(row[linkIndex] || "").trim();
    let url;
    try {
      url = new URL(link);
    } catch {
      continue;
    }
    if (!isVendorHost(url.hostname, vendor) || skuByLink.has(link)) continue;
    skuByLink.set(link, await lookupAndyMarkSku(link, fetcher));
  }

  const extendedSheet = [
    [...headers, "__AndyMark Shopify SKU"],
    ...sheetValues.slice(1).map((original) => {
    const link = String(original?.[linkIndex] || "").trim();
    return [...original, skuByLink.get(link) || ""];
    }),
  ];
  const result = buildVendorCsv(extendedSheet, vendor);
  return result;
}

async function slackApi(env, method, params = {}) {
  if (!env.SLACK_BOT_TOKEN) throw new Error("SLACK_BOT_TOKEN is not configured");
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) {
      form.append(key, typeof value === "object" ? JSON.stringify(value) : String(value));
    }
  }
  const response = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.SLACK_BOT_TOKEN}`,
      "content-type": "application/x-www-form-urlencoded; charset=utf-8",
    },
    body: form,
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(`Slack ${method} failed: ${result.error || response.status}`);
  return result;
}

function isDirectMessage(channelId = "", channelName = "", channelType = "") {
  return channelType === "im" || channelName.toLowerCase() === "directmessage" || channelId.startsWith("D");
}

export function resolveSubmissionTarget(privateMetadata, selectedChannelId = "") {
  let context = {};
  try {
    context = JSON.parse(privateMetadata || "{}");
  } catch {
    // Use the selected conversation when metadata is missing or malformed.
  }
  return {
    channelId: context.is_dm ? context.channel_id || selectedChannelId : selectedChannelId || context.channel_id || "",
    isDm: Boolean(context.is_dm),
    userId: context.user_id || "",
  };
}

function quickOrderModal(channelId = "", isDm = false, userId = "") {
  return {
    type: "modal",
    callback_id: "po_quick_order_submit",
    private_metadata: JSON.stringify({ channel_id: channelId, is_dm: isDm, user_id: userId }),
    title: { type: "plain_text", text: "Quick Order CSV" },
    submit: { type: "plain_text", text: "Create CSV" },
    close: { type: "plain_text", text: "Cancel" },
    blocks: [
      {
        type: "input",
        block_id: "vendor",
        label: { type: "plain_text", text: "Vendor" },
        element: {
          type: "static_select",
          action_id: "vendor_select",
          placeholder: { type: "plain_text", text: "Choose a vendor" },
          options: VENDOR_OPTIONS,
        },
      },
      ...(!isDm ? [{
        type: "input",
        block_id: "destination",
        label: { type: "plain_text", text: "Post CSV to" },
        element: {
          type: "conversations_select",
          action_id: "channel_select",
          default_to_current_conversation: true,
          filter: { include: ["public", "private"] },
        },
      }] : []),
    ],
  };
}

async function openQuickOrderModal(env, triggerId, channelId, isDm = false, userId = "") {
  if (!triggerId) throw new Error("Slack did not provide a modal trigger ID.");
  await slackApi(env, "views.open", {
    trigger_id: triggerId,
    view: quickOrderModal(channelId, isDm, userId),
  });
}

export function quickOrderFilename(vendor, date = new Date()) {
  const timestamp = date.toISOString().replace(/[-:.]/g, "");
  return `${vendor}-quick-order-${timestamp}.csv`;
}

export function vendorUploadInstructions(vendor) {
  switch (vendor) {
    case "wcp":
      return "Upload the CSV at <https://wcproducts.com/apps/quick-order|WestCoastProducts quick order>.";
    case "digikey":
      return "Upload the CSV at <https://www.digikey.com/en/mylists/|DigiKey My Lists>.";
    case "mouser":
      return "Upload the CSV at <https://www.mouser.com/en/price-availability/|Mouser Price & Availability>.";
    case "andymark":
      return "Paste the CSV contents (do not download the file for upload) at <https://andymark.com/pages/quick-order|AndyMark Quick Order>.";
    default:
      return "Open the vendor's quick-order page and follow its upload instructions.";
  }
}

async function uploadCsvToSlack(env, channelId, vendor, csv, count) {
  const filename = quickOrderFilename(vendor);
  const formatNote = vendor === "wcp" ? "The file includes a SKU,QTY header." : "The file has no header row.";
  const uploadInstructions = vendorUploadInstructions(vendor);
  const upload = await slackApi(env, "files.getUploadURLExternal", {
    filename,
    length: new TextEncoder().encode(csv).length,
  });
  const fileResponse = await fetch(upload.upload_url, {
    method: "POST",
    headers: { "content-type": "text/csv; charset=utf-8" },
    body: csv,
  });
  if (!fileResponse.ok) throw new Error(`Slack CSV upload failed: ${fileResponse.status}`);
  await slackApi(env, "files.completeUploadExternal", {
    files: [{ id: upload.file_id, title: `${VENDORS[vendor].label} quick order` }],
    channel_id: channelId,
    initial_comment: `Quick-order CSV for ${count} approved, unordered ${VENDORS[vendor]?.label || vendor} item${count === 1 ? "" : "s"}. Two columns: part number, quantity. ${formatNote} ${uploadInstructions}`,
  });
}

async function sendChannelMessage(env, channelId, text) {
  await slackApi(env, "chat.postMessage", { channel: channelId, text });
}

async function generateAndPost(env, target, vendor) {
  let channelId = target.channelId;
  if (!channelId && !target.isDm) throw new Error("Choose a Slack channel for the CSV.");
  try {
    if (target.isDm && target.userId) {
      const conversation = await slackApi(env, "conversations.open", { users: target.userId });
      channelId = conversation.channel?.id || channelId;
    }
    if (!channelId) throw new Error("Could not resolve the destination Slack conversation.");
    const rows = await readSheet(env);
    const result = await buildVendorCsvWithLookups(rows, vendor);
    await uploadCsvToSlack(env, channelId, vendor, result.csv, result.count);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Quick-order CSV generation failed: ${message}`);
    await sendChannelMessage(env, channelId, `Unable to create the quick-order CSV: ${message}`);
  }
}

async function verifySlackRequest(request, rawBody, secret) {
  const timestamp = request.headers.get("x-slack-request-timestamp") || "";
  const signature = request.headers.get("x-slack-signature") || "";
  const seconds = Number(timestamp);
  if (!secret || !Number.isInteger(seconds) || Math.abs(Date.now() / 1000 - seconds) > 300) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`v0:${timestamp}:${rawBody}`));
  const expected = `v0=${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  return constantTimeEqual(signature, expected);
}

function schedule(context, work) {
  context.waitUntil(work.catch((error) => console.error("Quick-order background action failed", error)));
}

async function handleSlackRequest(request, env, context) {
  const rawBody = await request.text();
  if (!await verifySlackRequest(request, rawBody, env.SLACK_SIGNING_SECRET)) {
    return textResponse("Invalid Slack signature", 401);
  }
  const form = new URLSearchParams(rawBody);
  if (form.has("payload")) {
    const payload = JSON.parse(form.get("payload"));
    if (payload.type === "shortcut" && payload.callback_id === "po_quick_order") {
      try {
        const channelId = payload.channel?.id || "";
        const isDm = isDirectMessage(channelId, payload.channel?.name || "", payload.channel?.is_im ? "im" : "");
        await openQuickOrderModal(env, payload.trigger_id, channelId, isDm, payload.user?.id || "");
      } catch (error) {
        console.error("Unable to open quick-order modal", error);
      }
      return textResponse("OK");
    }
    if (payload.type === "view_submission" && payload.view?.callback_id === "po_quick_order_submit") {
      const state = payload.view.state?.values || {};
      const vendor = state.vendor?.vendor_select?.selected_option?.value;
      const selectedChannel = state.destination?.channel_select?.selected_conversation || "";
      const target = resolveSubmissionTarget(payload.view.private_metadata, selectedChannel);
      schedule(context, generateAndPost(env, target, vendor));
      return jsonResponse({ response_action: "clear" });
    }
    return textResponse("OK");
  }

  if (form.get("command") === "/po-quick-order") {
    try {
      const channelId = form.get("channel_id") || "";
      const channelName = form.get("channel_name") || "";
      await openQuickOrderModal(
        env,
        form.get("trigger_id"),
        channelId,
        isDirectMessage(channelId, channelName),
        form.get("user_id") || "",
      );
      return jsonResponse({ response_type: "ephemeral", text: "Choose a vendor and destination in the dialog." });
    } catch (error) {
      return jsonResponse({ response_type: "ephemeral", text: `Unable to open quick-order form: ${error.message}` });
    }
  }
}

export default {
  async fetch(request, env, context) {
    const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    if (request.method === "GET" && path === "/health") return jsonResponse({ status: "ok" });
    if (request.method === "GET" && path === "/") return textResponse("PO Quick Order app ready");
    if (request.method === "POST" && path === "/slack/events") {
      try {
        return await handleSlackRequest(request, env, context);
      } catch (error) {
        console.error("Slack request processing failed", error);
        return jsonResponse({ error: "Unable to process Slack request" }, 500);
      }
    }
    return textResponse("Not Found", 404);
  },
};
