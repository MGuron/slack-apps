# PO Stock Status

This Cloudflare Worker receives VendorDiff webhook events, reads the purchase
order sheet, and posts Slack notifications when an event's variant is present
on a row whose Status column (column F) is `Approved` or blank. An
`out_of_stock` event sends a Slack notification for any matching purchase-order
row and changes that row's Status column to `Out of Stock`, even when it
previously had another status.

The sheet must have a product URL column (`Link`, `URL`, `Product Link`, or
`Product URL`) and `Status` in column F. Variant IDs are read from Shopify
`variant` query parameters, with the final URL path segment as a fallback.

## Configuration

Set these Worker environment variables:

| Variable | Description |
| --- | --- |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Google service account JSON credentials. |
| `SLACK_BOT_TOKEN` | Slack bot token with `chat:write`. |
| `SLACK_NOTIFICATION_CHANNEL_ID` | Channel that receives notifications. |
| `SLACK_USERGROUP_ID` | Optional Slack user group to mention. |

The service account must have Editor access to the configured purchase order
spreadsheet so it can update column F.

## Slack setup

Create or update the Slack app from `manifest.yaml`, install it in the
workspace, and copy its bot token into `SLACK_BOT_TOKEN`. Invite the bot to
the channel configured by `SLACK_NOTIFICATION_CHANNEL_ID`.

## Routes

- `GET /health` returns a health check.
- `POST /webhook` processes a VendorDiff version 1 payload. VendorDiff's
  plain-message test request is accepted without processing sheet or Slack
  actions.
- `POST /webhook/test` validates a VendorDiff version 1 payload without
  requiring a secret. Use this route for VendorDiff's webhook test request.

The webhook response reports `matched_events`. Invalid payloads return HTTP
400 and processing failures return HTTP 500.
