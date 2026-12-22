# PO Multi Import

A Cloudflare Worker Slack app for submitting one or more purchase requests in a
single workflow. It supports a Slack App Home button, a global shortcut, and
the `/po-multi-import` slash command.

Slack's modal blocks do not support editable table cells. This app terefore
uses a dynamic workflow: one item block per request, with **Next item** and
**Remove this item** buttons. A workflow supports up to 99 items.

The modal makes pages of up to 9 items because Slack limits a modal to 100
blocks. **Next item** adds to the current page. **Next page** appears only
when the current page is full or a later page already exists. The Page state is
stored temporarily in Cloudflare KV but all pages are submitted together.


## Fields

Each item asks for:

- Best quality for best price confirmation
- Confirmation that the shop was checked
- Subteam
- Item name/description
- Link
- Quantity
- Total cost
- Reason
- Needed-by date
- Notes
- Urgency
- In-person purchase preference

Submitted items are appended to the existing 17-column sheet:

| Sheet column | Form field |
| --- | --- |
| Item | Name/Description of Item(s) Needed |
| Num | Quantity |
| Link | Link to Item |
| Needed By | When do you need this by? |
| Category | Subteam |
| Status | Blank |
| Requested By | Slack user who submitted the form |
| Approver | Blank |
| Order date | Blank |
| Arrive by | Blank |
| Location | Blank |
| Per | Total Cost |
| Shipping | Blank |
| Total | Blank |
| Point of contact | Blank |
| Notes | Notes |
| Requested On | Time the workflow started |

## Configuration

Set these Worker secrets:

| Variable | Description |
| --- | --- |
| `SLACK_BOT_TOKEN` | Bot token for the installed Slack app (`xoxb-...`). |
| `SLACK_SIGNING_SECRET` | Signing secret used to verify Slack requests. |
| `SLACK_NOTIFICATION_CHANNEL_ID` | Channel that receives purchase-request notifications. |
| `SLACK_PURCHASER_ID` | Slack user ID that receives the detailed purchase-order DM. |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Service-account credentials as one JSON string. |
| `GOOGLE_SHEET_ID` | Destination spreadsheet ID. |
| `GOOGLE_WORKSHEET_NAME` | Worksheet tab name; defaults to `Sheet1`. |
| `SUBTEAM_OPTIONS` | Optional JSON array or comma-separated subteam names. |

The Worker also requires the `PO_STATE` KV namespace binding configured in
`wrangler.toml`.


## Deploy

1. Install dependencies with `npm install`.
2. Authenticate with Cloudflare using `npx wrangler login`.
3. Add secrets:

   ```powershell
   npx wrangler secret put SLACK_BOT_TOKEN
   npx wrangler secret put SLACK_SIGNING_SECRET
   npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON
   npx wrangler secret put GOOGLE_SHEET_ID
   npx wrangler secret put GOOGLE_WORKSHEET_NAME
   npx wrangler secret put SUBTEAM_OPTIONS
   ```

4. Deploy with `npm run deploy`.
5. Create or update the Slack app from `manifest.yaml`. It already uses the
   deployed `po-multi-import.mnguron19.workers.dev` endpoint. The manifest
   enables the app's Messages tab so it can send submission confirmations
   directly to the submitter.
6. Install/reinstall the app in the Slack workspace.
7. Check `https://YOUR-WORKER-DOMAIN/health`.

## Routes

| Route | Purpose |
| --- | --- |
| `GET /health` | Health check. |
| `POST /slack/events` | Slack slash commands, shortcuts, app-home buttons, modal actions, and submissions. |
