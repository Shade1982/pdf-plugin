# Permission justifications (for the "Notes for certification" field)

PDF Studio is a PDF viewer/editor. All processing happens locally; no data is collected or transmitted by the extension itself.

| Permission | Justification |
| --- | --- |
| `host_permissions: <all_urls>` | PDFs can be hosted on any website. The extension needs to (a) intercept navigations to PDF files on any origin and (b) fetch the PDF the user opened so it can be rendered. Equivalent to how other PDF viewer extensions (e.g. Adobe Acrobat) operate. No content scripts are injected into web pages. |
| `declarativeNetRequest` | Dynamic redirect rules send main-/sub-frame navigations that return a PDF to the extension's viewer page. In the default "Smart" mode the rule matches on response headers (`Content-Type: application/pdf`, not `Content-Disposition: attachment`), so downloads intended by the website are left to the browser. Per-site exclusions are `allow` rules. No rules are present when the user selects "Let the browser handle PDFs" (popup or Settings). The extension does not observe or read request/response data itself. |
| `webNavigation` | Detects navigation to local `file://*.pdf` files (when the user has granted file access) so they can open in the viewer. |
| `storage` | Saves user settings (name, language, date format, preferences) and custom stamps in `chrome.storage.sync`, so they follow the user's browser profile; saved signatures (images) are kept in `chrome.storage.local` on the device. No data is sent to the developer. |
| `contextMenus` | Adds "Open link in PDF Studio" / "Open this page in PDF Studio" to the right-click menu. |
| `web_accessible_resources: viewer.html` | Required so the redirect rule can target the extension's viewer page. |
| CSP `wasm-unsafe-eval` | pdf.js uses WebAssembly decoders (JBIG2, JPEG 2000, ICC colour) for image rendering. No remote code; all code is in the package. |
| Local Font Access (`queryLocalFonts`, runtime prompt – not a manifest permission) | Optional. When the user replaces text ("Whiteout & type over") whose font is embedded in the PDF, the extension asks for that one font by PostScript name so the replacement can be set in the genuine font; the browser shows its own permission prompt the first time. The font's embedding licence (OS/2 fsType) is honoured, font data is kept in memory only, the installed font list is only enumerated when the user opens the "Installed font…" picker in the text tool, and declining simply falls back to bundled open-source look-alike fonts. |

Remote network access by the extension:
1. Fetching the PDF the user chose to open (from the URL they navigated to).
2. Optional, user-configured only: the AI summary feature can send extracted document text to an OpenAI-compatible endpoint that the user enters in Settings. Disabled by default; the browser's on-device AI is used when available.

Test instructions for reviewers: install, then open any PDF link (e.g. https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf). The viewer opens; use "Stamp" → APPROVED and click on the page, then "Save" to download the flattened file. Settings → Language switches the UI to Dutch.
