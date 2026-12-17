# Permission justifications (for the "Notes for certification" field)

PDF Studio is a PDF viewer/editor. All processing happens locally; no data is collected or transmitted by the extension itself.

| Permission | Justification |
| --- | --- |
| `host_permissions: <all_urls>` | PDFs can be hosted on any website. The extension needs to (a) intercept navigations to PDF files on any origin and (b) fetch the PDF the user opened so it can be rendered. Equivalent to how other PDF viewer extensions (e.g. Adobe Acrobat) operate. No content scripts are injected into web pages. |
| `declarativeNetRequest` | A single dynamic redirect rule sends main-frame navigations to `*.pdf` URLs to the extension's viewer page. Rules are only present while the user has "Open PDF links in PDF Studio" enabled; the user can disable this at any time in the popup or Settings. |
| `webRequest` (observe only, non-blocking) | Fallback for PDFs served from URLs without a `.pdf` extension: `onHeadersReceived` is used to detect `Content-Type: application/pdf` on main-frame responses, after which the tab is navigated to the viewer. No request data is stored or sent anywhere. |
| `webNavigation` | Detects navigation to local `file://*.pdf` files (when the user has granted file access) so they can open in the viewer. |
| `storage` | Saves user settings (name, language, date format), saved signatures and custom stamps locally in `chrome.storage.local`. Nothing is synced. |
| `contextMenus` | Adds "Open link in PDF Studio" / "Open this page in PDF Studio" to the right-click menu. |
| `web_accessible_resources: viewer.html` | Required so the redirect rule can target the extension's viewer page. |
| CSP `wasm-unsafe-eval` | pdf.js uses WebAssembly decoders (JBIG2, JPEG 2000, ICC colour) for image rendering. No remote code; all code is in the package. |

Remote network access by the extension:
1. Fetching the PDF the user chose to open (from the URL they navigated to).
2. Optional, user-configured only: the AI summary feature can send extracted document text to an OpenAI-compatible endpoint that the user enters in Settings. Disabled by default; the browser's on-device AI is used when available.

Test instructions for reviewers: install, then open any PDF link (e.g. https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf). The viewer opens; use "Stamp" → APPROVED and click on the page, then "Save" to download the flattened file. Settings → Language switches the UI to Dutch.
