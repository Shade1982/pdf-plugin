# Submitting to the Microsoft Edge Add-ons store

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
Bump `version` in `public/manifest.json`, push a `v*` tag, upload the resulting zip as a new package in Partner Center and submit. The version in the zip must be higher than the published one.

## Chrome Web Store (optional)
Same assets apply. Requires a one-time $5 developer registration at https://chrome.google.com/webstore/devconsole. Screenshots must be 1280×800 or 640×400; the 300×300 logo should be resized to 128×128 (`public/icons/icon128.png` is fine).
