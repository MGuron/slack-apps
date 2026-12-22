const MAX_ITEMS = 99;
const MAX_PAGE_ITEMS = 9;
const SHEET_HEADERS = [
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
];

const WORKFLOW_FIELD_DEFINITIONS = [
  { key: "quality_confirmed", label: "Have you confirmed that the item is the best quality for the best price?", type: "radio", required: true },
  { key: "asked_around", label: "I already asked and looked around shop, and we do not have it.", type: "radio", required: true },
  { key: "needed_by", label: "When do you need this by?", type: "date", required: true },
  { key: "urgent", label: "Is this REALLY urgent?", type: "select", required: true },
];

const ITEM_FIELD_DEFINITIONS = [
  { key: "subteam", label: "Subteam", type: "select", required: true },
  { key: "description", label: "Name/Description of Item(s) Needed", type: "text", required: true, multiline: true },
  { key: "link", label: "Link to Item", type: "text", required: true },
  { key: "quantity", label: "Quantity", type: "number", required: true },
  { key: "total_cost", label: "Cost per Item", type: "decimal", required: true },
  { key: "reason", label: "Why do you need this item?", type: "text", required: true, multiline: true },
  { key: "notes", label: "Notes? (optional)", type: "text", required: false, multiline: true },
  { key: "in_person", label: "Should this be bought in-person? (optional)", type: "select", required: false },
];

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
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}

async function createGoogleAccessToken(credentials) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64UrlEncode(JSON.stringify({
    iss: credentials.client_email,
    scope: "https://www.googleapis.com/auth/spreadsheets",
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
  const assertion = `${unsignedToken}.${base64UrlEncode(new Uint8Array(signature))}`;
  const tokenUrl = credentials.token_uri || "https://oauth2.googleapis.com/token";
  const response = await fetch(tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  const result = await response.json();
  if (!response.ok || !result.access_token) {
    throw new Error(`Google token request failed: ${result.error_description || result.error || response.status}`);
  }
  return result.access_token;
}

function sheetRange(env, suffix) {
  const worksheet = env.GOOGLE_WORKSHEET_NAME || "Sheet1";
  return encodeURIComponent(`'${worksheet.replace(/'/g, "''")}'!${suffix}`);
}

async function googleValuesRequest(env, token, path, options = {}) {
  const endpoint = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(env.GOOGLE_SHEET_ID)}/values/${path}`;
  const response = await fetch(endpoint, {
    ...options,
    headers: {
      authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
  const result = await response.json();
  if (!response.ok) {
    const detail = result.error?.message || result.error?.status || JSON.stringify(result);
    throw new Error(`Google Sheets request failed (${response.status}): ${detail}`);
  }
  return result;
}

export async function appendSheetRows(env, rows) {
  if (!env.GOOGLE_SERVICE_ACCOUNT_JSON || !env.GOOGLE_SHEET_ID) {
    throw new Error("Google Sheets credentials are not configured");
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error("No purchase request rows were supplied");
  }
  const credentials = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const token = await createGoogleAccessToken(credentials);
  const headerRange = sheetRange(env, "A1:Q1");
  const headerResult = await googleValuesRequest(env, token, headerRange);
  const existingHeaders = headerResult.values?.[0] || [];
  if (existingHeaders.length === 0) {
    await googleValuesRequest(env, token, sheetRange(env, "A1"), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ range: `${env.GOOGLE_WORKSHEET_NAME || "Sheet1"}!A1`, values: [SHEET_HEADERS] }),
    });
  } else {
    const normalized = existingHeaders.map((header) => String(header).trim());
    if (normalized.length !== SHEET_HEADERS.length || normalized.some((header, index) => header !== SHEET_HEADERS[index])) {
      throw new Error("The spreadsheet header row does not match the PO Multi Import fields");
    }
  }
  await googleValuesRequest(
    env,
    token,
    `${sheetRange(env, "A1")}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ values: rows }),
    },
  );
}

function parseMetadata(rawMetadata) {
  try {
    const metadata = JSON.parse(rawMetadata || "{}");
    if (metadata.session_id && Array.isArray(metadata.pages)) {
      return {
        session_id: metadata.session_id,
        pages: metadata.pages,
        page: Number(metadata.page) || 1,
        item_ids: metadata.item_ids,
        next_id: Number(metadata.next_id) || 2,
        started_at: metadata.started_at || new Date().toISOString(),
      };
    }
  } catch {
    // Fall back to a fresh first item when Slack metadata is unavailable or malformed.
  }
  return {
    session_id: crypto.randomUUID(),
    pages: [[1]],
    page: 1,
    item_ids: [1],
    next_id: 2,
    started_at: new Date().toISOString(),
  };
}

function stateKey(metadata, page = metadata.page) {
  return `po-multi-import:${metadata.session_id}:page:${page}`;
}

async function savePageState(env, metadata, stateValues) {
  if (!env.PO_STATE) throw new Error("PO_STATE KV namespace is not configured");
  await env.PO_STATE.put(stateKey(metadata), JSON.stringify(stateValues));
}

async function loadPageState(env, metadata, page = metadata.page) {
  if (!env.PO_STATE) throw new Error("PO_STATE KV namespace is not configured");
  const value = await env.PO_STATE.get(stateKey(metadata, page));
  return value ? JSON.parse(value) : {};
}

async function loadWorkflowState(env, metadata, currentStateValues) {
  const merged = {};
  for (let page = 1; page <= metadata.pages.length; page += 1) {
    const pageState = page === metadata.page
      ? currentStateValues
      : await loadPageState(env, metadata, page);
    Object.assign(merged, pageState);
  }
  return merged;
}

function subteamOptions(env) {
  const configured = env.SUBTEAM_OPTIONS;
  let names;
  if (configured) {
    try {
      const parsed = JSON.parse(configured);
      names = Array.isArray(parsed) ? parsed : String(configured).split(",");
    } catch {
      names = String(configured).split(",");
    }
  } else {
    names = ["Operations", "Mechanical", "Electrical", "Programming", "Business", "Build"];
  }
  return names.map((name) => String(name).trim()).filter(Boolean).slice(0, 100).map((name) => ({
    text: { type: "plain_text", text: name },
    value: name,
  }));
}

function yesNoOptions() {
  return ["Yes", "No"].map((name) => ({
    text: { type: "plain_text", text: name },
    value: name,
  }));
}

function getStateValue(stateValues, blockId, actionId) {
  const value = stateValues?.[blockId]?.[actionId];
  if (!value) return "";
  if (value.selected_option) return value.selected_option.value || "";
  if (value.selected_date) return value.selected_date;
  return value.value || "";
}

function initialOption(options, value) {
  if (!value) return undefined;
  return options.find((option) => option.value === value);
}

function workflowBlockId(key) {
  return `workflow-${key}`;
}

function blockId(itemId, key) {
  return `item-${itemId}-${key}`;
}

function inputBlock(id, definition, stateValues, env) {
  const value = getStateValue(stateValues, id, definition.key);
  let element;
  if (definition.type === "radio") {
    const options = yesNoOptions();
    element = {
      type: "radio_buttons",
      action_id: definition.key,
      options,
      ...(initialOption(options, value) ? { initial_option: initialOption(options, value) } : {}),
    };
  } else if (definition.type === "select") {
    const options = definition.key === "subteam" ? subteamOptions(env) : yesNoOptions();
    element = {
      type: "static_select",
      action_id: definition.key,
      placeholder: { type: "plain_text", text: "Choose an option" },
      options,
      ...(initialOption(options, value) ? { initial_option: initialOption(options, value) } : {}),
    };
  } else if (definition.type === "date") {
    element = {
      type: "datepicker",
      action_id: definition.key,
      placeholder: { type: "plain_text", text: "Select a date" },
      ...(value ? { initial_date: value } : {}),
    };
  } else if (definition.type === "number" || definition.type === "decimal") {
    element = {
      type: "number_input",
      is_decimal_allowed: definition.type === "decimal",
      action_id: definition.key,
      ...(value ? { initial_value: value } : {}),
    };
  } else {
    element = {
      type: "plain_text_input",
      action_id: definition.key,
      multiline: Boolean(definition.multiline),
      ...(value ? { initial_value: value } : {}),
    };
  }
  return {
    type: "input",
    block_id: id,
    optional: !definition.required,
    label: { type: "plain_text", text: definition.label },
    element,
  };
}

function itemBlocks(itemId, position, stateValues, env) {
  const blocks = [{
    type: "section",
    block_id: `item-${itemId}-header`,
    text: { type: "mrkdwn", text: `*Item ${position}*` },
  }];
  for (const definition of ITEM_FIELD_DEFINITIONS) {
    blocks.push(inputBlock(blockId(itemId, definition.key), definition, stateValues, env));
  }
  return blocks;
}

export function buildModalView(env, metadata, stateValues = {}) {
  const itemIds = metadata.item_ids;
  const page = metadata.page || 1;
  const pageCount = metadata.pages?.length || 1;
  const totalItemCount = metadata.pages?.flat().length || itemIds.length;
  const blocks = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: "Submit one or more purchase requests. Add items below to keep building the same workflow run.",
      },
    },
  ];
  if (page === 1) {
    for (const definition of WORKFLOW_FIELD_DEFINITIONS) {
      blocks.push(inputBlock(
        workflowBlockId(definition.key),
        definition,
        stateValues,
        env,
      ));
    }
  }
  if (metadata.error_message) {
    blocks.push({
      type: "context",
      elements: [{ type: "mrkdwn", text: `:warning: ${metadata.error_message}` }],
    });
  }
  itemIds.forEach((itemId, index) => {
    blocks.push(...itemBlocks(itemId, index + 1, stateValues, env));
    if (itemIds.length > 1) {
      blocks.push({
        type: "actions",
        block_id: `item-${itemId}-remove`,
        elements: [{
          type: "button",
          action_id: "remove_item",
          text: { type: "plain_text", text: "Remove this item" },
          style: "danger",
          value: String(itemId),
        }],
      });
    }
  });
  const canAddItem = itemIds.length < MAX_PAGE_ITEMS && totalItemCount < MAX_ITEMS;
  if (canAddItem) {
    blocks.push({
      type: "actions",
      block_id: "add_item_action",
      elements: [{
        type: "button",
        action_id: "add_item",
        text: { type: "plain_text", text: "Next item" },
        value: "add",
      }],
    });
  }
  if (totalItemCount >= MAX_ITEMS) {
    blocks.push({
      type: "context",
      elements: [{ type: "mrkdwn", text: `Maximum of ${MAX_ITEMS} items reached.` }],
    });
  }
  const navigationElements = [];
  if (page > 1) {
    navigationElements.push({
      type: "button",
      action_id: "previous_page",
      text: { type: "plain_text", text: "Previous page" },
      value: "previous",
    });
  }
  const canOpenNextPage = itemIds.length === MAX_PAGE_ITEMS
    && page === pageCount
    && totalItemCount < MAX_ITEMS;
  if (page < pageCount || canOpenNextPage) {
    navigationElements.push({
      type: "button",
      action_id: "next_page",
      text: { type: "plain_text", text: "Next page" },
      value: "next",
    });
  }
  if (navigationElements.length) {
    blocks.push({
      type: "actions",
      block_id: "page_navigation",
      elements: navigationElements,
    });
  }
  blocks.push({
    type: "context",
    elements: [{ type: "mrkdwn", text: `Page ${page} of ${pageCount} • ${totalItemCount}/${MAX_ITEMS} items` }],
  });
  return {
    type: "modal",
    callback_id: "po_multi_import",
    private_metadata: JSON.stringify(metadata),
    title: { type: "plain_text", text: "PO Multi Import" },
    submit: { type: "plain_text", text: "Submit items" },
    close: { type: "plain_text", text: "Cancel" },
    clear_on_close: true,
    blocks,
  };
}

export function validateSubmission(metadata, stateValues) {
  const errors = {};
  for (const definition of WORKFLOW_FIELD_DEFINITIONS) {
    const id = workflowBlockId(definition.key);
    const value = getStateValue(stateValues, id, definition.key).trim();
    if (definition.required && !value) {
      errors[id] = "This field is required.";
    }
  }
  for (const itemId of metadata.item_ids) {
    for (const definition of ITEM_FIELD_DEFINITIONS) {
      const id = blockId(itemId, definition.key);
      const value = getStateValue(stateValues, id, definition.key).trim();
      if (definition.required && !value) {
        errors[id] = "This field is required.";
      } else if (definition.key === "link" && value) {
        try {
          const url = new URL(value);
          if (!["http:", "https:"].includes(url.protocol)) throw new Error("Unsupported protocol");
        } catch {
          errors[id] = "Enter a valid http(s) URL.";
        }
      } else if (definition.key === "quantity" && value) {
        const quantity = Number(value);
        if (!Number.isInteger(quantity) || quantity <= 0) {
          errors[id] = "Enter a whole number greater than zero.";
        }
      } else if (definition.key === "total_cost" && value) {
        const cost = Number(value);
        if (!Number.isFinite(cost) || cost < 0) {
          errors[id] = "Enter a valid non-negative cost per item.";
        }
      }
    }
  }
  return errors;
}

export function submissionRows(metadata, stateValues, requestedBy) {
  const workflowValue = (key) => getStateValue(
    stateValues,
    workflowBlockId(key),
    key,
  ).trim();
  const valueFor = (itemId, key) => getStateValue(
    stateValues,
    blockId(itemId, key),
    key,
  ).trim();
  return metadata.item_ids.map((itemId) => [
    valueFor(itemId, "description"),
    valueFor(itemId, "quantity"),
    valueFor(itemId, "link"),
    workflowValue("needed_by"),
    valueFor(itemId, "subteam"),
    "",
    requestedBy,
    "",
    "",
    "",
    "",
    valueFor(itemId, "total_cost"),
    "",
    "",
    "",
    valueFor(itemId, "notes"),
    metadata.started_at,
  ]);
}

async function slackApi(env, method, payload) {
  if (!env.SLACK_BOT_TOKEN) throw new Error("SLACK_BOT_TOKEN is not configured");
  const formEncoded = method === "users.info";
  const response = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.SLACK_BOT_TOKEN}`,
      "content-type": formEncoded
        ? "application/x-www-form-urlencoded"
        : "application/json; charset=utf-8",
    },
    body: formEncoded
      ? new URLSearchParams(payload).toString()
      : JSON.stringify(payload),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) {
    throw new Error(`Slack ${method} failed: ${result.error || response.status}`);
  }
  return result;
}

async function openModal(env, triggerId) {
  const sessionId = crypto.randomUUID();
  return slackApi(env, "views.open", {
    trigger_id: triggerId,
    view: buildModalView(env, {
      session_id: sessionId,
      pages: [[1]],
      page: 1,
      item_ids: [1],
      next_id: 2,
      started_at: new Date().toISOString(),
    }),
  });
}

async function updateModal(env, payload) {
  const metadata = parseMetadata(payload.view?.private_metadata);
  const stateValues = payload.view?.state?.values || {};
  const action = payload.actions?.[0];
  await savePageState(env, metadata, stateValues);
  const totalItemCount = metadata.pages.flat().length;
  if (action?.action_id === "add_item"
    && metadata.item_ids.length < MAX_PAGE_ITEMS
    && totalItemCount < MAX_ITEMS) {
    metadata.item_ids.push(metadata.next_id);
    metadata.next_id += 1;
    metadata.pages[metadata.page - 1] = metadata.item_ids;
  } else if (action?.action_id === "remove_item" && metadata.item_ids.length > 1) {
    metadata.item_ids = metadata.item_ids.filter((itemId) => String(itemId) !== action.value);
    metadata.pages[metadata.page - 1] = metadata.item_ids;
  } else if (action?.action_id === "next_page") {
    if (metadata.page === metadata.pages.length && totalItemCount < MAX_ITEMS) {
      metadata.pages.push([metadata.next_id]);
      metadata.next_id += 1;
    }
    metadata.page += 1;
    metadata.item_ids = metadata.pages[metadata.page - 1];
    const nextState = await loadPageState(env, metadata);
    return slackApi(env, "views.update", {
      view_id: payload.container?.view_id,
      hash: payload.view?.hash,
      view: buildModalView(env, metadata, nextState),
    });
  } else if (action?.action_id === "previous_page" && metadata.page > 1) {
    metadata.page -= 1;
    metadata.item_ids = metadata.pages[metadata.page - 1];
    const previousState = await loadPageState(env, metadata);
    return slackApi(env, "views.update", {
      view_id: payload.container?.view_id,
      hash: payload.view?.hash,
      view: buildModalView(env, metadata, previousState),
    });
  }
  return slackApi(env, "views.update", {
    view_id: payload.container?.view_id,
    hash: payload.view?.hash,
    view: buildModalView(env, metadata, stateValues),
  });
}

async function postSlackMessage(env, payload) {
  return slackApi(env, "chat.postMessage", payload);
}

export function buildPurchaseRequestNotification(env, requestedBy, rows) {
  const channel = env.SLACK_NOTIFICATION_CHANNEL_ID?.trim();
  if (!channel) throw new Error("SLACK_NOTIFICATION_CHANNEL_ID is not configured");
  const tableRows = [
    [
      { type: "raw_text", text: "Quantity" },
      { type: "raw_text", text: "Name/Description of Item(s) Needed" },
    ],
    ...rows.map((row) => [
      { type: "raw_text", text: row[1] || " " },
      { type: "raw_text", text: row[0] || " " },
    ]),
  ];
  return {
    channel,
    text: `A Purchase Request has been submitted by ${requestedBy} for:`,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `A Purchase Request has been submitted by *${requestedBy}* for:`,
        },
      },
      {
        type: "table",
        column_settings: [
          { align: "right" },
          { is_wrapped: true },
        ],
        rows: tableRows,
      },
    ],
  };
}

export function buildPurchaseOrderDm(env, requestedBy, metadata, stateValues) {
  const purchaserId = env.SLACK_PURCHASER_ID?.trim();
  if (!purchaserId) throw new Error("SLACK_PURCHASER_ID is not configured");
  const workflowValue = (key) => getStateValue(
    stateValues,
    workflowBlockId(key),
    key,
  ).trim();
  const itemValue = (itemId, key) => getStateValue(
    stateValues,
    blockId(itemId, key),
    key,
  ).trim();
  const headers = [
    "Subteam",
    "Name/Description of Item(s) Needed",
    "Link to Item",
    "Quantity",
    "Total Cost",
    "Why do you need this item?",
    "When do you need this by?",
    "Notes?",
    "Is this REALLY urgent?",
  ];
  const itemRows = metadata.item_ids.map((itemId) => [
    itemValue(itemId, "subteam"),
    itemValue(itemId, "description"),
    itemValue(itemId, "link"),
    itemValue(itemId, "quantity"),
    itemValue(itemId, "total_cost"),
    itemValue(itemId, "reason"),
    workflowValue("needed_by"),
    itemValue(itemId, "notes"),
    workflowValue("urgent"),
  ].map((answer) => ({ type: "raw_text", text: answer || " " })));

  const tableBlock = {
    type: "table",
    column_settings: headers.map(() => ({ is_wrapped: true })),
    rows: [
      headers.map((header) => ({ type: "raw_text", text: header })),
      ...itemRows,
    ],
  };
  return {
    channel: purchaserId,
    text: `Purchase Order Submission from ${requestedBy}`,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*Purchase Order Submission from ${requestedBy}*`,
        },
      },
      tableBlock,
    ],
  };
}

function appHomeView() {
  return {
    type: "home",
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: "*PO Multi Import*\nSubmit one or more purchase requests in one workflow.",
        },
      },
      {
        type: "actions",
        block_id: "po_multi_import_home",
        elements: [{
          type: "button",
          action_id: "open_po_multi_import",
          text: { type: "plain_text", text: "Submit purchase request" },
          style: "primary",
          value: "open",
        }],
      },
    ],
  };
}

async function publishAppHome(env, userId) {
  return slackApi(env, "views.publish", { user_id: userId, view: appHomeView() });
}

export function slackDisplayName(user) {
  return user?.profile?.display_name?.trim()
    || user?.profile?.real_name?.trim()
    || user?.real_name?.trim()
    || user?.name?.trim()
    || user?.username?.trim()
    || user?.id
    || "Unknown submitter";
}

export async function resolveSlackDisplayName(env, user) {
  const fallback = slackDisplayName(user);
  if (!user?.id) return fallback;
  try {
    const result = await slackApi(env, "users.info", { user: user.id });
    return slackDisplayName(result.user) || fallback;
  } catch (error) {
    console.warn("Unable to resolve Slack display name; using fallback", {
      message: error.message,
      user_id: user.id,
    });
    return fallback;
  }
}

async function verifySlackRequest(request, rawBody, secret) {
  const timestamp = request.headers.get("x-slack-request-timestamp") || "";
  const signature = request.headers.get("x-slack-signature") || "";
  const seconds = Number(timestamp);
  if (!secret || !Number.isInteger(seconds) || Math.abs(Date.now() / 1000 - seconds) > 300) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`v0:${timestamp}:${rawBody}`),
  );
  return constantTimeEqual(signature, `v0=${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`);
}

function scheduleSlackWork(context, work) {
  context.waitUntil(work.catch((error) => {
    console.error("Slack background action failed", error);
  }));
}

async function handleSlackRequest(request, env, context) {
  const rawBody = await request.text();
  if (!await verifySlackRequest(request, rawBody, env.SLACK_SIGNING_SECRET)) {
    return textResponse("Invalid Slack signature", 401);
  }

  const contentType = request.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const body = JSON.parse(rawBody);
    if (body.type === "url_verification") return jsonResponse({ challenge: body.challenge });
    if (body.type === "event_callback" && body.event?.type === "app_home_opened") {
      scheduleSlackWork(context, publishAppHome(env, body.event.user));
      return textResponse("OK");
    }
    return textResponse("OK");
  }

  const form = new URLSearchParams(rawBody);
  if (form.has("payload")) {
    const payload = JSON.parse(form.get("payload"));
    if (payload.type === "shortcut" && payload.callback_id === "po_multi_import") {
      await openModal(env, payload.trigger_id);
      return textResponse("OK");
    }
    if (payload.type === "block_actions") {
      const action = payload.actions?.[0];
      if (action?.action_id === "open_po_multi_import") {
        await openModal(env, payload.trigger_id);
      } else if (["add_item", "remove_item", "next_page", "previous_page"].includes(action?.action_id)) {
        await updateModal(env, payload);
      }
      return textResponse("OK");
    }
    if (payload.type === "view_submission" && payload.view?.callback_id === "po_multi_import") {
      const metadata = parseMetadata(payload.view.private_metadata);
      const stateValues = payload.view.state?.values || {};
      await savePageState(env, metadata, stateValues);
      const allStateValues = await loadWorkflowState(env, metadata, stateValues);
      metadata.item_ids = metadata.pages.flat();
      const errors = validateSubmission(metadata, allStateValues);
      if (Object.keys(errors).length > 0) {
        const errorBlockId = Object.keys(errors)[0];
        const itemMatch = errorBlockId.match(/^item-(\d+)-/);
        if (itemMatch) {
          const errorItemId = Number(itemMatch[1]);
          const errorPageIndex = metadata.pages.findIndex((pageItems) =>
            pageItems.includes(errorItemId));
          if (errorPageIndex >= 0 && errorPageIndex + 1 !== metadata.page) {
            metadata.page = errorPageIndex + 1;
            metadata.item_ids = metadata.pages[errorPageIndex];
            metadata.error_message = errors[errorBlockId];
            const errorPageState = await loadPageState(env, metadata);
            return jsonResponse({
              response_action: "update",
              view: buildModalView(env, metadata, errorPageState),
            });
          }
        }
        return jsonResponse({ response_action: "errors", errors });
      }
      scheduleSlackWork(context, (async () => {
        try {
          const requestedBy = await resolveSlackDisplayName(env, payload.user);
          const rows = submissionRows(metadata, allStateValues, requestedBy);
          await appendSheetRows(env, rows);
          await postSlackMessage(
            env,
            buildPurchaseRequestNotification(env, requestedBy, rows),
          );
          await postSlackMessage(
            env,
            buildPurchaseOrderDm(env, requestedBy, metadata, allStateValues),
          );
          await postSlackMessage(env, {
            channel: payload.user.id,
            text: `Submitted ${rows.length} purchase request${rows.length === 1 ? "" : "s"} to the PO sheet.`,
          });
        } catch (error) {
          console.error("Unable to append PO requests", {
            message: error.message,
            stack: error.stack,
          });
          await postSlackMessage(env, {
            channel: payload.user.id,
            text: `Unable to submit purchase requests: ${error.message}`,
          });
          throw error;
        }
      })());
      return jsonResponse({ response_action: "clear" });
    }
    return textResponse("OK");
  }

  if (form.get("command") === "/po-multi-import") {
    await openModal(env, form.get("trigger_id"));
    return new Response(null, { status: 200 });
  }
  return textResponse("OK");
}

export default {
  async fetch(request, env, context) {
    const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    if (request.method === "GET" && path === "/health") {
      return jsonResponse({ status: "ok" });
    }
    if (request.method === "GET" && path === "/") {
      return textResponse("PO Multi Import app ready");
    }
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
