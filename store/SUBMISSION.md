# Submitting to the Microsoft Edge Add-ons store

Published listing: https://microsoftedge.microsoft.com/addons/detail/bkcolhnhlpjkpkbjdkeinjhcbcafkmpn (Store ID `0RDCK9SX7HQC`).

Everything needed is in this folder; the package is produced by the release workflow.

## One-time setup
1. Sign in at https://partner.microsoft.com/dashboard/microsoftedge/ with a Microsoft account and register for the Edge program (free).
2. Create a new extension submission.

## Per submission
| Field | Source |
| --- | --- |
| Package (.zip) | `pdf-plugin-<version>.zip` from the GitHub release for the tag you are publishing |
| Store logo 300×300 | `store/store-logo-300.png` |
| Screenshots 1280×800 | `store/screenshots/*.png` (regenerate with `node scripts/store-screenshots.mjs` after a build) |
| Listing, English | `store/listing-en.md` |
| Listing, Dutch | `store/listing-nl.md` (add a second store-listing language in Partner Center) |
| Privacy policy URL | https://github.com/Shade1982/pdf-plugin/blob/main/PRIVACY.md |
| Support URL | https://github.com/Shade1982/pdf-plugin/issues |
| Notes for certification | `store/permissions-justification.md` |
| Visibility | Public (or Hidden if you only want to share the install link with colleagues) |
| Pricing | Free |

Mark "Does your extension collect personal information?" as **No** (nothing is collected by the extension; an optional, user-configured AI endpoint is described in the privacy policy).

## Updates
Bump `version` in `public/manifest.json`, commit, and push a `v*` tag. The workflow builds the zip, creates the GitHub release and – once the secrets below exist – uploads the package to Partner Center and submits it for certification automatically (`scripts/edge-publish.mjs`). The version must be higher than the published one.

Without the secrets, upload the release zip manually under **Packages** in Partner Center and click **Submit**.

### Automatic store publishing (one-time setup)
1. Partner Center → **Publish API** → **Create API credentials**; note the Client ID and API key (shown once).
2. GitHub → repository **Settings → Secrets and variables → Actions**, create:
   `EDGE_CLIENT_ID`, `EDGE_API_KEY`, `EDGE_PRODUCT_ID` (the Product ID from the Extension overview page).
3. Optionally create an environment named `edge-addons-store` with required reviewers if you want a manual approval gate before each store submission.

Listing texts, screenshots and the privacy answers are not covered by the API – change those in Partner Center.

## Chrome Web Store (optional)
Same assets apply. Requires a one-time $5 developer registration at https://chrome.google.com/webstore/devconsole. Screenshots must be 1280×800 or 640×400; the 300×300 logo should be resized to 128×128 (`public/icons/icon128.png` is fine).
