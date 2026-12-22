import { GOOGLE_SHEET_ID, GOOGLE_WORKSHEET_NAME, PO_SHEET_HEADERS } from "../../shared-cloudflare-config.js";

const VENDORS = {
  wcp: { url: "https://wcproducts.com" },
  am: { url: "https://andymark.com" },
  ctre: { url: "https://store.ctr-electronics.com" },
  ttb: { url: "https://www.thethriftybot.com" },
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function textResponse(text, status = 200) {
  return new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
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
  return btoa(binary).replace(/=/g, "").replace(/\//g, "_").replace(/\+/g, "-");
}

function pemToArrayBuffer(pem) {
  const encoded = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

async function googleAccessToken(credentials) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64UrlEncode(JSON.stringify({
    iss: credentials.client_email,
    scope: "https://www.googleapis.com/auth/spreadsheets",
    aud: credentials.token_uri || "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const unsigned = `${header}.${claims}`;
  const key = await crypto.subtle.importKey(
    "pkcs8", pemToArrayBuffer(credentials.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"],
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const response = await fetch(credentials.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${base64UrlEncode(new Uint8Array(signature))}` }),
  });
  const result = await response.json();
  if (!response.ok || !result.access_token) throw new Error(`Google authentication failed: ${result.error_description || result.error || response.status}`);
  return result.access_token;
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

async function slackApi(env, method, params = {}) {
  if (!env.SLACK_BOT_TOKEN) throw new Error(`Slack ${method} failed: SLACK_BOT_TOKEN is not configured`);
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    form.append(key, typeof value === "object" ? JSON.stringify(value) : String(value));
  }
  const response = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.SLACK_BOT_TOKEN}`, "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
    body: form,
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Slack ${method} failed: invalid JSON response (${response.status})`);
  }
  if (!response.ok || !result.ok) {
    throw new Error(`Slack ${method} failed: ${result.error || `HTTP ${response.status}`}${result.response_metadata?.messages?.length ? ` — ${result.response_metadata.messages.join(", ")}` : ""}`);
  }
  return result;
}

async function downloadSlackFile(env, fileId) {
  const info = await slackApi(env, "files.info", { file: fileId });
  const file = info.file;
  const url = file.url_private_download || file.url_private;
  if (!url) throw new Error("Slack did not provide a downloadable CSV file.");
  const response = await fetch(url, { headers: { authorization: `Bearer ${env.SLACK_BOT_TOKEN}` } });
  if (!response.ok) throw new Error(`Could not download Slack file: ${response.status}`);
  return { name: file.name || "", text: await response.text() }; 
}

function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') { field += '"'; index += 1; }
      else quoted = !quoted;
    } else if (char === "," && !quoted) { row.push(field); field = ""; }
    else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field); if (row.some((value) => value.trim())) rows.push(row); row = []; field = "";
    } else field += char;
  }
  row.push(field); if (row.some((value) => value.trim())) rows.push(row);
  return rows;
}

async function getJson(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...(options.headers || {}), "user-agent": "Mozilla/5.0" } });
  if (!response.ok) throw new Error(`Vendor request failed: ${response.status}`);
  return response.json();
}

async function getShopifyProduct(handle, storeUrl) {
  const payload = await getJson(`${storeUrl.replace(/\/$/, "")}/products/${encodeURIComponent(handle)}.js`);
  const variants = payload.variants || [];
  const variant = variants[0] || {};
  return { title: payload.title || handle, handle, link: `${storeUrl}/products/${handle}`, price: priceToDollars(variant.price), num: 0 };
}

async function getShopifyCatalog(storeUrl) {
  const payload = await getJson(`${storeUrl.replace(/\/$/, "")}.json?limit=250`);
  return payload.products || [];
}

function findCatalogSku(products, sku) {
  const normalized = sku.trim().toUpperCase();
  for (const product of products) {
    for (const variant of product.variants || []) {
      if ((variant.sku || "").trim().toUpperCase() === normalized) {
        return product.handle;
      }
    }
  }
  return null;
}

async function getRevProduct(sku) {
  const homepage = await fetch("https://www.revrobotics.com", { headers: { "user-agent": "Mozilla/5.0" } });
  if (!homepage.ok) throw new Error(`REV Robotics lookup failed: ${homepage.status}`);
  const html = await homepage.text();
  const match = html.match(/graphQLToken\\?"?:\\?"([^"\\]+)/) || html.match(/graphQLToken[^a-zA-Z0-9]*([A-Za-z0-9_-]+)/);
  if (!match) throw new Error("Could not find the REV Robotics storefront token.");
  const token = match[1];
  const query = `query ProductBySku($sku: String!) { site { product(sku: $sku) { name sku path variants(first:50){edges{node{sku name prices{price{value}}}}}}}}`;
  const response = await fetch("https://www.revrobotics.com/graphql", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables: { sku: sku.toUpperCase() } }),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(`REV Robotics lookup failed: ${response.status}`);
  const product = payload?.data?.site?.product;
  if (!product) throw new Error(`SKU ${sku} is not a valid part for REV Robotics`);
  const variants = (product.variants?.edges || []).map((edge) => edge.node).filter(Boolean);
  const selected = variants.find((variant) => (variant.sku || "").toUpperCase() === sku.toUpperCase()) || variants[0];
  const price = priceToDollars(selected?.prices?.price?.value);
  const path = (product.path || "").replace(/^\//, "");
  return { title: product.name || sku, handle: path || sku.toLowerCase(), link: `https://www.revrobotics.com/${path}`, price };
}

function normalizePrice(value) {
  if (value == null) return 0;
  const text = String(value).replace(/[$,]/g, "").replace(/[^0-9.-]/g, "");
  if (!text || !/^[-]?\d+(\.\d+)?$/.test(text)) return 0;
  return Math.round(Number(text) * 100);
}

function priceToDollars(value) {
  if (value == null) return "0.00";
  const text = String(value).replace(/[$,]/g, "").trim();
  if (!text || !/^[-]?\d+(\.\d+)?$/.test(text)) return "0.00";

  const amount = Number(text);
  const dollars = text.includes(".") ? amount : amount / 100;
  return dollars.toFixed(2);
}

async function productsFromCsv(csvText) {
  const rows = parseCsv(csvText);
  if (!rows.length) throw new Error("The CSV file is empty.");
  let start = 0;
  const header = rows[0].map((value) => value.trim().toLowerCase());
  if (header.length === 2 && (header[0] === "handle" || header[0] === "sku") && (header[1] === "quantity" || header[1] === "qty")) start = 1;
  const results = [];
  const catalogs = new Map();
  for (let rowIndex = start; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    if (!row || row.length !== 2) throw new Error(`Row ${rowIndex + 1} must contain exactly two columns.`);
    const handle = row[0].trim().toLowerCase();
    const quantity = Number(row[1].trim());
    if (!handle) throw new Error(`Row ${rowIndex + 1} has no product handle.`);
    if (!Number.isInteger(quantity) || quantity < 1) throw new Error(`Row ${rowIndex + 1} quantity must be a whole number.`);

    let product;
    if (handle.startsWith("wcp")) {
      product = await getShopifyProduct(handle, VENDORS.wcp.url);
    } else if (handle.startsWith("am")) {
      if (!catalogs.has("am")) catalogs.set("am", await getShopifyCatalog(`${VENDORS.am.url}/collections/view-all/products`));
      const resolved = findCatalogSku(catalogs.get("am"), handle);
      if (!resolved) throw new Error(`SKU ${handle} is not a valid part for Andymark`);
      product = await getShopifyProduct(resolved, VENDORS.am.url);
    } else if (handle.startsWith("rev")) {
      product = await getRevProduct(handle);
    } else if (handle.startsWith("ttb")) {
      if (!catalogs.has("ttb")) catalogs.set("ttb", await getShopifyCatalog(`${VENDORS.ttb.url}/products`));
      const resolved = findCatalogSku(catalogs.get("ttb"), handle);
      if (!resolved) throw new Error(`SKU ${handle} is not a valid part for ThriftyBot`);
      product = await getShopifyProduct(resolved, VENDORS.ttb.url);
    } else if (/^\d{2}-\d{6}$/.test(handle) || handle.startsWith("lic")) {
      if (!catalogs.has("ctre")) catalogs.set("ctre", await getShopifyCatalog(`${VENDORS.ctre.url}/collections/all-products/products`));
      const resolved = findCatalogSku(catalogs.get("ctre"), handle);
      if (!resolved) throw new Error(`SKU ${handle} is not a valid part for CTR Electronics`);
      product = await getShopifyProduct(resolved, VENDORS.ctre.url);
    } else throw new Error(`SKU ${handle} is not a valid part for any vendor`);

    results.push({ Title: product.title, Num: quantity, Link: product.link, Price: product.price });
  }
  if (!results.length) throw new Error("The CSV contains no product rows.");
  return results;
}

async function appendProductsToSheet(env, results) {
  if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) throw new Error("Google Sheets credentials are not configured");
  const sheetId = GOOGLE_SHEET_ID;
  const credentials = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const token = await googleAccessToken(credentials);
  const worksheet = GOOGLE_WORKSHEET_NAME;
  const worksheetRange = `'${worksheet.replace(/'/g, "''")}'`;
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(worksheetRange)}`;

  const metadataResponse = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}?fields=properties.title,sheets.properties.title`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const metadataPayload = await metadataResponse.json();
  if (!metadataResponse.ok) {
    throw new Error(`Google Sheets could not access spreadsheet ID ${sheetId}: ${metadataPayload.error?.message || metadataResponse.status}. Verify the ID and share the spreadsheet with ${credentials.client_email}.`);
  }
  const availableSheets = (metadataPayload.sheets || []).map((sheet) => sheet.properties?.title).filter(Boolean);
  if (!availableSheets.includes(worksheet)) {
    throw new Error(`Google Sheet does not contain worksheet tab "${worksheet}". Available tabs: ${availableSheets.join(", ") || "none"}.`);
  }

  const headerResponse = await fetch(`${base}!1:1`, { headers: { authorization: `Bearer ${token}` } });
  const headerPayload = await headerResponse.json();
  if (!headerResponse.ok) throw new Error(`Google Sheets request failed: ${headerPayload.error?.message || headerResponse.status}`);
  let headers = headerPayload.values?.[0] || [];
  if (!headers.length) {
    headers = PO_SHEET_HEADERS;
    const appendHeader = await fetch(`${base}:append?valueInputOption=USER_ENTERED`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ values: [headers] }),
    });
    if (!appendHeader.ok) throw new Error("Could not create Google Sheet headers");
  }
  const aliases = {
    title: "Item", item: "Item", name: "Item", description: "Item",
    num: "Num", qty: "Num", quantity: "Num",
    link: "Link", url: "Link",
    price: "Per", per: "Per", "cost per item": "Per",
    "needed by": "Needed By", needed_by: "Needed By",
    "requested by": "Requested By", requested_by: "Requested By",
  };
  const fields = headers.map((header) => aliases[String(header).trim().toLowerCase()] || null);
  const missing = ["Item", "Num", "Link", "Needed By", "Requested By", "Per"].filter((field) => !fields.includes(field));
  if (missing.length) throw new Error(`Google Sheet is missing columns: ${missing.join(", ")}`);
  const rows = results.map((result) => fields.map((field) => {
    if (field === "Item") return result.Title || "";
    if (field === "Num") return result.Num || "";
    if (field === "Link") return result.Link || "";
    if (field === "Per") return result.Price || "";
    if (field === "Needed By") return result["Needed By"] || "";
    if (field === "Requested By") return result["Requested By"] || "";
    return "";
  }));
  const append = await fetch(`${base}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ range: worksheetRange, majorDimension: "ROWS", values: rows }),
  });
  const payload = await append.json();
  if (!append.ok) throw new Error(`Google Sheets append failed: ${payload.error?.message || append.status}`);
}

async function slackPost(env, channel, text) {
  await slackApi(env, "chat.postMessage", { channel, text, unfurl_links: false });
}

function openUploadModal() {
  return {
    type: "modal", callback_id: "shopify_csv_upload",
    title: { type: "plain_text", text: "Import Vendor CSV" }, submit: { type: "plain_text", text: "Import" }, close: { type: "plain_text", text: "Cancel" },
    blocks: [
      { type: "input", block_id: "csv_file", label: { type: "plain_text", text: "CSV file" }, element: { type: "file_input", action_id: "upload", filetypes: ["csv"], max_files: 1 } },
      { type: "input", block_id: "destination", label: { type: "plain_text", text: "Post confirmation in" }, element: { type: "conversations_select", action_id: "channel", default_to_current_conversation: true, filter: { include: ["public"] } } },
      { type: "input", block_id: "needed_by", label: { type: "plain_text", text: "Needed by" }, element: { type: "datepicker", action_id: "date" } },
    ],
  };
}

async function handleShortcut(env, payload) {
  await slackApi(env, "views.open", { trigger_id: payload.trigger_id, view: openUploadModal() });
}

async function handleSubmission(env, payload) {
  const state = payload.view.state.values;
  const fileId = state.csv_file.upload.files[0]?.id;
  if (!fileId) throw new Error("Please select a CSV file.");
  const neededBy = state.needed_by.date.selected_date;
  const formattedDate = neededBy ? new Date(`${neededBy}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC" }) : "";
  const userId = payload.user.id;
  let requestedBy = payload.user.name || payload.user.username || payload.user.real_name || userId;
  try {
    const userInfo = await slackApi(env, "users.info", { user: userId });
    const profile = userInfo.user.profile || {};
    requestedBy = profile.display_name || profile.real_name || userInfo.user.real_name || requestedBy;
  } catch {
  }
  const file = await downloadSlackFile(env, fileId);
  if (!file.name.toLowerCase().endsWith(".csv")) throw new Error("Please select a CSV file.");
  const results = await productsFromCsv(file.text);
  for (const result of results) { result["Needed By"] = formattedDate; result["Requested By"] = requestedBy; }
  await appendProductsToSheet(env, results);
  const channel = state.destination.channel.selected_conversation;
  const mention = (env.SLACK_IMPORT_MENTION || "").trim();
  const entries = results.map((result) => `> \`${result.Title}\` | link: <${result.Link}|open> | Qty: \`${result.Num}\` | Price: \`$${result.Price}\` | Needed by: \`${result["Needed By"]}\` | Requested by: \`${result["Requested By"]}\``).join("\n");
  await slackPost(env, channel, `${mention ? `${mention} ` : ""}<@${userId}> imported a CSV file into the PO Sheet.\n*Imported entries:*\n${entries}`);
}

async function handleSlackRequest(request, env, context) {
  const rawBody = await request.text();
  if (!await verifySlackRequest(request, rawBody, env.SLACK_SIGNING_SECRET)) return textResponse("Invalid Slack signature", 401);
  const contentType = request.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const body = JSON.parse(rawBody);
    if (body.type === "url_verification") return jsonResponse({ challenge: body.challenge });
    return textResponse("OK");
  }
  const form = new URLSearchParams(rawBody);
  if (!form.has("payload")) return textResponse("OK");
  const payload = JSON.parse(form.get("payload"));
  if (payload.type === "shortcut" && payload.callback_id === "upload_shopify_csv") {
    context.waitUntil(handleShortcut(env, payload));
  } else if (payload.type === "view_submission" && payload.view.callback_id === "shopify_csv_upload") {
    context.waitUntil((async () => {
      try {
        await handleSubmission(env, payload);
      } catch (error) {
        await slackPost(env, payload.user.id, `I couldn't process that CSV: ${error.message}`);
      }
    })());
  }
  return jsonResponse(payload.type === "view_submission" ? {} : { response_type: "ephemeral", text: "Opening upload form." });
}

export { parseCsv, normalizePrice, priceToDollars, getShopifyProduct, getRevProduct };

export default {
  async fetch(request, env, context) {
    const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    if (request.method === "GET" && path === "/") return textResponse("PO CSV Import app ready");
    if (request.method === "GET" && path === "/health") return jsonResponse({ status: "ok" });
    if (request.method === "POST" && ["/", "/slack/events", "/api/index"].includes(path)) {
      try { return await handleSlackRequest(request, env, context); }
      catch { return jsonResponse({ error: "Unable to process Slack request" }, 500); }
    }
    return textResponse("Not Found", 404);
  },
};
