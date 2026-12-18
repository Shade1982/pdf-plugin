# PDF Studio – PDF extension for Microsoft Edge (and Chrome)

[![Get it from Microsoft Edge Add-ons](https://img.shields.io/badge/Microsoft%20Edge-Get%20the%20add--on-0078D4?logo=microsoftedge&logoColor=white)](https://microsoftedge.microsoft.com/addons/detail/bkcolhnhlpjkpkbjdkeinjhcbcafkmpn)
[![Build](https://github.com/Shade1982/pdf-plugin/actions/workflows/build.yml/badge.svg)](https://github.com/Shade1982/pdf-plugin/actions/workflows/build.yml)
[![Latest release](https://img.shields.io/github/v/release/Shade1982/pdf-plugin?label=release)](https://github.com/Shade1982/pdf-plugin/releases/latest)

A Manifest V3 browser extension that opens PDFs in its own viewer and adds the
tools the official Adobe extension lacks in the browser – most notably
**dynamic approval / rejection stamps** with your name, date and time.

| Feature | How |
| --- | --- |
| **Open & read PDFs** | Clicking any `.pdf` link (or a URL that serves `application/pdf`) opens it in PDF Studio. Also open local files, drag & drop, or use the toolbar popup. Zoom, rotate, page navigation, text selection and full‑text search. |
| **Fill & Sign** | Interactive AcroForm fields are editable. Add free text and check marks anywhere. Place signatures or initials. |
| **Edit** | **Whiteout & type over** – drag over existing text to cover it and type replacement text in a matching size (the practical equivalent of Acrobat's "Edit text"). Black‑out boxes, rectangles, ellipses, lines, arrows, freehand pen, insert images. Colour/fill/thickness/opacity options, undo/redo (`Ctrl+Z`/`Y`), single‑key tool shortcuts. |
| **Markup** | Highlight, underline and strikethrough by selecting text; sticky‑note comments. Saved as real PDF annotations, so they show up (and can be edited/removed) in Acrobat and other readers. |
| **Pages** | Thumbnail organiser: drag to reorder, rotate, delete, insert pages from other PDFs, extract pages to a new document, crop a page. Your edits follow their pages. |
| **Headers, footers, watermark** | Page numbers (`{page} / {pages}`), date, file name, your name in header/footer slots; diagonal text watermark. |
| **Signature stamp** | Draw with mouse / pen / touch, type with a script font, or upload an image (white background removed automatically). Signatures can be saved and reused. |
| **Dynamic stamps** | Built‑in APPROVED, REJECTED, REVIEWED, RECEIVED, SIGNED, DRAFT, FINAL, CONFIDENTIAL, VOID. Dynamic stamps insert your name, the date/time and (optionally) a comment at the moment they are applied. Create unlimited custom stamps (text, colour, border, which dynamic fields to include); hide built‑ins you don't use. |
| **Combine / merge** | Combine any number of PDFs, reorder them, pick page ranges (`1-3, 5, 8-`), and open or download the result. The currently open (edited) document can be included. |
| **AI summary** | Uses the browser's built‑in AI (Edge/Chrome Prompt or Summarizer API) when available, otherwise any OpenAI‑compatible endpoint (OpenAI, Azure OpenAI, Ollama, LM Studio…) that you configure. Streams the result; copy as Markdown. |
| **Print** | Prints the document *with* your filled fields, signatures and stamps, honouring mixed page sizes/orientations. |
| **Languages** | English and Dutch (Nederlands). Follows the browser/OS language automatically, with a manual switch in Settings. Covers the UI, built‑in stamp texts (APPROVED → GOEDGEKEURD…), date formatting and the AI summary language. |
| **Save** | Download a flattened copy – form values, text, check marks, signatures and stamps are burnt into the PDF so they show in any reader. |

Rendering is done by [pdf.js](https://mozilla.github.io/pdf.js/); editing and
merging by [pdf-lib](https://pdf-lib.js.org/). Everything runs locally in the
browser – nothing is uploaded unless you configure an external AI endpoint.

## Install

### Option A – Microsoft Edge Add-ons store (recommended)

**[Install PDF Studio from the Edge Add-ons store](https://microsoftedge.microsoft.com/addons/detail/bkcolhnhlpjkpkbjdkeinjhcbcafkmpn)** – one click, automatic updates, no developer mode. Store ID `0RDCK9SX7HQC`.

### Option B – download a build

Every push to `main` is built by GitHub Actions and published on the
[Releases](../../releases) page:

* **Numbered releases** (`pdf-plugin-<version>.zip`) – stable, created when a `v*` tag is pushed.
* **"Latest build (main)"** pre-release (`pdf-plugin-latest.zip`) – overwritten on every push, for trying the newest changes.
Unzip it somewhere permanent, then continue with "Load it into Edge" below.

### Option C – build it yourself

```bash
npm install
npm run build        # type-checks, bundles to ./dist and copies pdf.js assets
```

### Load it into Edge

1. Open `edge://extensions`, turn on **Developer mode**.
2. Click **Load unpacked** and select the unzipped folder (or `dist` if you built it).
3. (Optional) On the extension's *Details* page enable **Allow access to file URLs**
   so local `file:///…pdf` files open in PDF Studio.

Chrome works the same way via `chrome://extensions`.

Publishing: pushing a `v*` tag builds the package, creates the GitHub release **and submits the new version to the Edge Add-ons store** automatically (see [store/SUBMISSION.md](store/SUBMISSION.md)). Privacy policy: [PRIVACY.md](PRIVACY.md).

To produce a zip locally: `npm run zip`. To publish a release, bump `version` in
`public/manifest.json`, commit, and push a matching tag (`git tag v1.0.1 && git push --tags`);
the workflow verifies the tag against the manifest and attaches the zip to a GitHub release.

## Usage notes

* **Toolbar** – *Open*, *Save*, *Print*, page/zoom controls, then the tools:
  *Select*, *Text*, *Check*, *Sign*, *Stamp*, and *Combine*, *Summary*, *Find*.
  The `⋮` menu offers "Open in browser's PDF viewer", settings, and clearing
  added items.
* **Placing items** – after choosing a signature or stamp the cursor shows a
  preview; click on the page to drop it. Drag to move, use the corner handle to
  resize, `Delete` or the ✕ to remove. Text boxes have A−/A+ font controls.
* **Stamps** – set *Your name* and the date format in **Settings** so
  APPROVED/REJECTED stamps carry the right details. REJECTED asks for a
  comment/reason by default. Custom stamps: *Stamp → + New custom stamp* or
  **Settings → Stamps**.
* **Editing** – *Edit ▾* holds whiteout/black‑out, shapes, pen and image
  insertion; *Markup ▾* holds highlight/underline/strikethrough/notes; *Document ▾*
  opens the page organiser, crop, header/footer and watermark. A bar under the
  toolbar shows colour, fill, thickness and opacity for the active tool (or the
  selected item). Headers, footers and watermarks are locked items – remove them
  via the `⋮` menu.
* **Shortcuts** – `Ctrl+O` open, `Ctrl+S` save, `Ctrl+P` print, `Ctrl+F` find,
  `Ctrl +/−/0` zoom, `Ctrl+Z`/`Ctrl+Y` undo/redo. Tools: `V` select, `T` text,
  `W` whiteout, `B` black‑out, `R` rectangle, `E` ellipse, `L` line, `A` arrow,
  `P` pen, `H` highlight, `U` underline, `S` strikethrough, `N` note, `I` image.
  `Esc` leaves the current tool. `Alt+Shift+P` opens the popup.
* **Context menu** – right‑click a link → *Open link in PDF Studio*.
* **Language** – *Automatic* uses the browser UI language (which follows the OS
  by default); override it under **Settings → Language**. Custom stamps keep the
  text you typed; built‑in stamps are translated.
* **AI** – built‑in browser AI requires a recent Edge/Chrome with the Prompt or
  Summarizer API enabled (see `edge://flags`). Otherwise enter an endpoint,
  model and key under **Settings → AI summary** and use *Test connection*.
  API keys are stored only in the extension's local storage.

## Development

```bash
npm run dev          # rebuild on change (reload the extension in edge://extensions)
npm test             # unit tests (geometry, flattening, merge, stamps, parsing)
npm run typecheck
npm run smoke        # builds, then drives the real extension in headless Chromium
npm run icons        # regenerate PNG icons (and the 300px store logo) from the inline SVG
npm run screenshots  # regenerate store screenshots from the built extension
```

Project layout:

```
public/manifest.json         MV3 manifest
src/background/              service worker: PDF interception (DNR + content-type fallback), context menu
src/viewer/                  the viewer app (pdf.js), overlays, tools, dialogs, panels, print
src/options/, src/popup/     settings page and toolbar popup
src/pdf/                     pdf-lib operations: coordinate mapping, flattening, merging, text extraction
src/shared/                  types, storage, stamp/signature rendering, DOM helpers
src/ai/                      AI providers (browser built-in, OpenAI-compatible)
src/locales/<lang>.json      UI strings; copied to dist/_locales/<lang>/messages.json at build time
scripts/                     icon generator, Playwright smoke test, store screenshot generator
store/                       Edge Add-ons listing texts (EN/NL), permission notes, screenshots, submission checklist
public/fonts/                bundled OFL/Apache handwriting fonts for typed signatures
tests/                       vitest unit tests
```

### How PDFs are intercepted

A `declarativeNetRequest` dynamic rule redirects main‑frame requests for
`http(s)://…*.pdf` to `viewer.html?file=<url>`. Because MV3 cannot block based
on response headers, PDFs served without a `.pdf` extension are detected via
`webRequest.onHeadersReceived` (`Content-Type: application/pdf`, not
`attachment`) and the tab is re‑navigated to the viewer. `file://` PDFs are
handled through `webNavigation`. The toggle in the popup/settings disables all
of this; "Open in browser's PDF viewer" adds a one‑time allow rule.

### Localisation

`src/locales/<lang>.json` uses the Chrome `messages.json` format so one file
serves both the manifest (`__MSG_extName__` via `default_locale`) and the
runtime `t()` helper in `src/shared/i18n.ts`. Static markup is translated via
`data-i18n`, `data-i18n-title`, `data-i18n-placeholder` and `data-i18n-html`
attributes; dynamic strings call `t(key, ...substitutions)` with `$1`‑style
placeholders. Built‑in stamps are defined without labels and resolved through
`getBuiltinStamps()`. To add a language: copy `en.json`, translate, and add the
code to `SUPPORTED_LANGS` plus the `<select id="language">` in `options.html`.
A unit test fails if the bundles' keys drift apart.

### How edits are saved

Form values are written by pdf.js (`saveDocument`). Overlays are stored in
*displayed‑page* coordinates (points, top‑left origin, page rotation applied)
and mapped to PDF user space by `src/pdf/geometry.ts`, which accounts for
`/Rotate` and the CropBox origin so that images appear upright for the reader.
`flattenOverlays` then burns images, text, check marks and shapes into the page
content stream with pdf-lib, and writes highlight/underline/strikeout/note
overlays as PDF annotations (with appearance streams and popups). Non‑Latin
text that Helvetica cannot encode is rasterised instead.

Page operations (`applyPageOps`, `insertPages`, `extractPages`) rebuild the
document bytes and reload it; `remapOverlays` moves existing overlays to their
new page index and rotates/shifts their geometry, and header/footer text is
regenerated so page numbers stay correct.

**Why no in‑place text editing?** PDFs store positioned glyphs, not paragraphs,
usually with subsetted fonts that lack the characters you would type. Acrobat
gets around this with its own font library and layout engine. The browser
equivalent is the *Whiteout & type over* tool: cover the old text with a white
box and type the new text on top.
