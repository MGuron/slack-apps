# PO Quick Order Slack app

Create a vendor CSV from rows in the shared `Purchase Order` worksheet. The app
includes rows whose `Status` is `Approved` and whose `Order date` is blank,
then keeps only rows whose `Link` belongs to the selected vendor.

Run `/po-quick-order` or choose **Create Quick Order CSV** from Slack shortcuts.
Select DigiKey, Mouser, WestCoastProducts, or AndyMark and a destination; the
app uploads the generated CSV there. When invoked in a direct message, the app
opens/resolves that DM with Slack and shares the CSV back in the same DM.

## CSV format and current URL mapping

CSV files contain two columns: vendor part identifier and quantity. The
WestCoastProducts file includes the `SKU,QTY` header; other vendors currently
receive headerless files. Values are CSV-escaped and quantities must be
positive whole numbers.

AndyMark uses its paste-order format instead: each line contains `SKU quantity`
with a space between the values, and multiple lines are separated by a comma.

| Vendor | First column |
| --- | --- |
| DigiKey | Manufacturer part number from the DigiKey product URL. |
| Mouser | Final product-detail path segment from the Mouser URL. |
| WestCoastProducts | Shopify product handle from the `/products/` URL path. |
| AndyMark | Shopify variant SKU looked up from the product page (for example, `am-3101-4700`). If the link includes a `variant` ID, that exact variant is selected. |

The DigiKey mapping is designed for the stated manufacturer-part-number quick
order format. The Mouser and WestCoastProducts mappings are initial URL-based
defaults and have not been verified against each vendor's current upload
template; confirm those templates before relying on them for an order.

## Slack and Worker setup

1. Create or update the Slack app from `manifest.yaml`, install it, and enable
   interactivity and the `/po-quick-order` command at the configured Worker URL.
2. Grant the bot scopes `chat:write`, `commands`, and `files:write`.
2. Grant the bot scopes `chat:write`, `commands`, `channels:read`,
   `groups:read`, `files:write`, and `im:write`.
3. Configure the Worker secrets `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, and
   `GOOGLE_SERVICE_ACCOUNT_JSON`.
4. Share the spreadsheet with the service account email as a Viewer.
5. From the repository root, run `npm install`, then deploy with
   `npm exec nx run po-quick-order:deploy`.

The shared sheet ID and worksheet tab are set in
`packages/shared-cloudflare-config.js`. Run local development with
`npm exec nx run po-quick-order:dev`; set the secrets in `.dev.vars` for local
use. Run tests with `npm exec nx run po-quick-order:test`.
