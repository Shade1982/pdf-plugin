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
| **Edit** | **Whiteout & type over** – drag over existing text and type the replacement: it is set in the **document's own font**, at the original size, baseline and colour, so the edit is inconspicuous (the practical equivalent of Acrobat's "Edit text"; see [Replacing text](#replacing-text)). Typed text can otherwise use Helvetica, Times, Courier, bundled open-source twins of Arial, Times New Roman, Courier New, Calibri, Cambria and Georgia, or any font installed on your computer, with bold, italic, underline, strikethrough and left/centre/right alignment. **Redaction** – the text, images, drawings and annotations under a whiteout or black‑out box are *removed* from the saved file, not just painted over. Redact from a text selection, every match of a search, or by pattern (IBAN, BSN, e‑mail, phone, card numbers, dates); review a summary before saving (see [Redaction](#redaction)). Rectangles, ellipses, lines, arrows, freehand pen, insert images. Colour/fill/thickness/opacity options, undo/redo (`Ctrl+Z`/`Y`), single‑key tool shortcuts. |
| **Markup** | Highlight, underline and strikethrough by selecting text; sticky‑note comments. Saved as real PDF annotations, so they show up (and can be edited/removed) in Acrobat and other readers. |
| **Pages** | Thumbnail organiser: drag to reorder, rotate, delete, insert pages from other PDFs, extract pages to a new document, crop a page. Your edits follow their pages. |
| **Headers, footers, watermark** | Page numbers (`{page} / {pages}`), date, file name, your name in header/footer slots; diagonal text watermark. |
| **Signature stamp** | Draw with mouse / pen / touch, type with a script font, or upload an image (white background removed automatically). Signatures can be saved and reused, each with its own remembered size on the page. |
| **Dynamic stamps** | Built‑in APPROVED, REJECTED, REVIEWED, RECEIVED, SIGNED, DRAFT, FINAL, CONFIDENTIAL, VOID. Dynamic stamps insert your name, the date/time and (optionally) a comment at the moment they are applied. Create unlimited custom stamps (text, colour, border, which dynamic fields to include); hide built‑ins you don't use. |
| **Combine / merge** | Combine any number of PDFs, reorder them, pick page ranges (`1-3, 5, 8-`), and open or download the result. The currently open (edited) document can be included, and **Add from open tabs** pulls in PDFs that are already open in other browser tabs – no need to save them to disk first. |
| **AI summary** | Uses the browser's built‑in AI (Edge/Chrome Prompt or Summarizer API) when available, otherwise any OpenAI‑compatible endpoint (OpenAI, Azure OpenAI, Ollama, LM Studio…) that you configure. Streams the result; copy as Markdown. |
| **Print** | Prints the document *with* your filled fields, signatures and stamps, honouring mixed page sizes/orientations. |
| **Languages** | English and Dutch (Nederlands). Follows the browser/OS language automatically, with a manual switch in Settings. Covers the UI, built‑in stamp texts (APPROVED → GOEDGEKEURD…), date formatting and the AI summary language. |
| **Save / Save as** | Files saved by PDF Studio reopen with their edits still editable (see [Re‑editable files](#re-editable-files)). Desktop‑style saving: *Save as* opens the operating system's own dialog so you pick the folder and name; afterwards *Save* writes straight back to that file. Files opened through the Open dialog or dropped onto the viewer are overwritten in place. The saved copy is flattened – form values, text, check marks, signatures and stamps are burnt into the PDF so they show in any reader. |

Rendering is done by [pdf.js](https://mozilla.github.io/pdf.js/); editing and
merging by [pdf-lib](https://pdf-lib.js.org/). Everything runs locally in the
browser – nothing is uploaded unless you configure an external AI endpoint.

## Replacing text

A whiteout box looks at the text underneath and takes over its font, size,
baseline, left edge and colour; on save the replacement is written with the
**same embedded font program** as the surrounding text, so widths and shapes
match exactly.

Embedded fonts are usually subsets that only contain the glyphs the document
used. When you type a character the font lacks, that character alone falls
back, in this order:

1. another copy of the same font elsewhere in the document;
2. **the same font installed on your computer** – the browser asks once whether
   PDF Studio may use your installed fonts (Edge/Chrome only); the font's own
   embedding licence is respected and nothing is stored;
3. a bundled metric‑compatible twin (Liberation Sans/Serif/Mono for Arial,
   Times New Roman and Courier New; Carlito for Calibri; Caladea for Cambria;
   Gelasio for Georgia);
4. a standard font.

Only steps 3 and 4 are visible; the save confirmation then tells you which
characters were affected. The on‑screen preview uses the same fonts, so missing
glyphs already look different while you type.

## Redaction

Whiteout and black‑out boxes are real redactions: when you save, the content
underneath is deleted from the PDF rather than hidden behind a rectangle.

**Marking what to redact**

* Drag a black‑out (`B`) or whiteout (`W`) box.
* Select text and right‑click → *Redact selection*, *Replace text…* or *Redact
  all occurrences of …*.
* In the find bar (`Ctrl+F`): **Redact all** / **Replace all…** for every match
  in the document; replacements are typed in the document's own font.
* *Document → Redact by pattern…* finds IBANs, Dutch BSNs, e‑mail addresses,
  phone numbers, payment‑card numbers and dates (numbers are validated with
  their check digits), lets you review the list, and marks them.

Marks show a red dashed outline until they are applied. On save, a summary
lists per page what will be removed (characters, images, drawings,
annotations, form fields) before anything is written.

**What happens on save**

* Text is removed glyph by glyph (including invisible OCR text); the surrounding
  text keeps its position. Images that are fully covered are deleted; partially
  covered images have the covered pixels blanked. Vector drawings that cross a
  box are cut at the box edge. Annotations and form fields under the box are
  deleted, `ActualText` alternatives are stripped, and objects that are no
  longer referenced are dropped from the file.
* By default (Settings → *Saving*) hidden information goes too: document
  metadata, bookmarks, attachments and scripts.
* The result is cross‑checked glyph by glyph with pdf.js's own font engine
  before the file is written. If any glyph is still found under a box, saving
  fails with an error instead of producing a file that merely looks redacted.
* Anything that can't be processed safely is removed rather than left in place:
  images in formats the browser can't decode (JPEG 2000, JBIG2, CCITT fax) and
  text in fonts whose glyph widths can't be measured are deleted wholesale, and
  you get a notice saying so.
* Limitations: document‑level data outside the page (e.g. the structure tree
  text of other pages) is not inspected; encrypted documents can't be redacted –
  remove the password first.

## Re‑editable files

With *Keep edits editable* (Settings → *Saving*, on by default) a saved file
also carries your edits – text boxes, stamps, signatures, headers – and a copy
of the document underneath, so opening it again in PDF Studio brings everything
back movable and editable. Other readers simply see the flattened result.
Redactions are applied to the embedded copy as well, so they remain final. The
copy roughly doubles the file size; it is skipped for documents over 40 MB.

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

Chrome works the same way via `chrome://extensions`. Edge/Chrome 128 or newer is required.

Publishing: pushing a `v*` tag builds the package, creates the GitHub release **and submits the new version to the Edge Add-ons store** automatically (see [store/SUBMISSION.md](store/SUBMISSION.md)). Privacy policy: [PRIVACY.md](PRIVACY.md).

To produce a zip locally: `npm run zip`. To publish a release, bump `version` in
`public/manifest.json`, commit, and push a matching tag (`git tag v1.0.1 && git push --tags`);
the workflow verifies the tag against the manifest and attaches the zip to a GitHub release.

## Usage notes

* **Toolbar** – *Open*, *Save*, *Save as*, *Print*, page/zoom controls, then the tools:
  *Select*, *Text*, *Check*, *Sign*, *Stamp*, and *Combine*, *Summary*, *Find*.
  The `⋮` menu offers "Save as…", "Open in browser's PDF viewer", settings,
  and clearing added items.
* **Saving** – uses the File System Access API (Chrome/Edge 86+), so no
  extra permission is needed and the file is created directly in the folder
  you choose (it inherits that folder's access rights like any new file there;
  the browser also applies its usual mark‑of‑the‑web). PDFs opened from a URL
  or a `file://` link have no writable handle, so their first *Save* also
  shows the dialog, like *Save as*. Where the API is unavailable – e.g. the viewer embedded in a
  web page's frame – *Save* falls back to a normal browser download.
* **Placing items** – after choosing a signature or stamp the cursor shows a
  preview; click on the page to drop it. Drag to move, use the corner handle to
  resize, `Delete` or the ✕ to remove. A saved signature remembers its size:
  resize it and click *Use this size by default* in the options bar, or set
  *Size on page* in the signature dialog's *Saved* tab; it is placed at that size
  from then on. Text boxes have A−/A+ font controls;
  font, bold/italic/underline/strikethrough (`Ctrl+B`/`I`/`U`) and alignment
  live in the options bar under the toolbar.
* **Stamps** – set *Your name* and the date format in **Settings** so
  APPROVED/REJECTED stamps carry the right details. REJECTED asks for a
  comment/reason by default. Custom stamps: *Stamp → + New custom stamp* or
  **Settings → Stamps**. Settings and custom stamps follow your browser
  profile (like bookmarks) when browser sync is on, so you set them up once;
  signatures stay on the device.
* **Editing** – *Edit ▾* holds whiteout/black‑out, shapes, pen and image
  insertion; *Markup ▾* holds highlight/underline/strikethrough/notes; *Document ▾*
  opens the page organiser, crop, header/footer and watermark. A bar under the
  toolbar shows colour, fill, thickness and opacity for the active tool (or the
  selected item). Headers, footers and watermarks are locked items – remove them
  via the `⋮` menu.
* **Shortcuts** – `Ctrl+O` open, `Ctrl+S` save, `Ctrl+Shift+S` save as, `Ctrl+P`
  print, `Ctrl+F` find,
  `Ctrl +/−/0` zoom, `Ctrl+Z`/`Ctrl+Y` undo/redo. Tools: `V` select, `T` text,
  `W` whiteout, `B` black‑out, `R` rectangle, `E` ellipse, `L` line, `A` arrow,
  `P` pen, `H` highlight, `U` underline, `S` strikethrough, `N` note, `I` image.
  `Esc` leaves the current tool. `Alt+Shift+P` opens the popup.
* **Context menu** – right‑click a link → *Open link in PDF Studio*.
* **PDF handling** (popup or **Settings → PDF handling**) – *Smart* opens PDFs
  meant for viewing in PDF Studio and lets the browser download PDFs a site
  marks as an attachment (bank statements, generated reports …). *Always open in
  PDF Studio* overrides such downloads; *Let the browser handle PDFs* turns
  interception off. In Smart mode PDFs embedded in web pages (iframes) use the
  browser's viewer unless *Also open PDFs embedded in web pages* is ticked.
  **Excluded websites** lists hosts (optionally with subdomains) whose PDFs are
  never intercepted.
* **Language** – *Automatic* uses the browser UI language (which follows the OS
  by default); override it under **Settings → Language**. Custom stamps keep the
  text you typed; built‑in stamps are translated.
* **AI** – built‑in browser AI requires a recent Edge/Chrome with the Prompt or
  Summarizer API enabled (see `edge://flags`). Otherwise enter an endpoint,
  model and key under **Settings → AI summary** and use *Test connection*.
  API keys are stored only in the extension's storage (synced with your
  browser profile together with the other settings, if you have browser sync
  turned on).

## Development

```bash
npm run dev          # rebuild on change (reload the extension in edge://extensions)
npm test             # unit tests (geometry, flattening, merge, stamps, parsing)
npm run typecheck
npm run smoke        # builds, then drives the real extension in headless Chromium (incl. Content-Disposition/mode/exclusion scenarios)
npm run icons        # regenerate PNG icons (and the 300px store logo) from the inline SVG
npm run screenshots  # regenerate store screenshots from the built extension
```

Project layout:

```
public/manifest.json         MV3 manifest
src/background/              service worker: applies PDF interception rules, context menu, file:// handling
src/viewer/                  the viewer app (pdf.js), overlays, tools, dialogs, panels, print
src/options/, src/popup/     settings page and toolbar popup
src/pdf/                     pdf-lib operations: coordinate mapping, flattening, merging, text extraction
src/shared/                  types, storage, PDF handling rules (pdf-handling.ts), stamp/signature rendering, DOM helpers
src/ai/                      AI providers (browser built-in, OpenAI-compatible)
src/locales/<lang>.json      UI strings; copied to dist/_locales/<lang>/messages.json at build time
scripts/                     icon generator, Playwright smoke test, store screenshot generator
store/                       Edge Add-ons listing texts (EN/NL), permission notes, screenshots, submission checklist
public/fonts/                bundled OFL/Apache handwriting fonts for typed signatures
tests/                       vitest unit tests
```

### How PDFs are intercepted

Interception is fully declarative (`declarativeNetRequest`, dynamic rules built
in [`src/shared/pdf-handling.ts`](src/shared/pdf-handling.ts) from the settings);
the service worker only rebuilds the rule set when settings change.

* **Smart** (default) – one redirect rule with a `responseHeaders` condition
  (Chrome/Edge 128+). The browser evaluates it *after* the server has answered,
  so the decision is based on the real headers of the original request:
  `Content-Type: application/pdf` (or `x-pdf`) **and not**
  `Content-Disposition: attachment…` → `viewer.html?file=<url>`. Attachments,
  non‑PDF responses, non‑GET navigations and anything on an excluded host are
  left to the browser. `Content-Disposition` wins over `Content-Type`; header
  names and values are matched case‑insensitively; the URL (with or without
  `.pdf`) plays no role. Only top‑level navigations are redirected unless
  *Also open PDFs embedded in web pages* is enabled: a frame may be invisible
  (web apps print or hand off PDFs through hidden iframes, and
  `iframe.contentWindow.print()` breaks once the frame is cross‑origin), and
  the browser's own viewer handles visible embeds fine. Web apps with their
  own PDF viewer (OneDrive/SharePoint, for example) load the file into a frame
  through a short‑lived link that cannot be fetched a second time; with this
  option on, such frames are detected and handed back to the browser (see
  below), but excluding the site is the cleaner choice.
* **Always open in PDF Studio** – the historic URL rule (`http(s)://…*.pdf`,
  evaluated before the request is sent) plus a header rule without the
  attachment exclusion. Every PDF opens in the viewer, even when a site wants it
  downloaded.
* **Let the browser handle PDFs** – no rules.

Excluded websites become higher‑priority `allow` rules anchored on the request
host (`^https?://host(:port)?/…`, optionally `([^/]*\.)?host` for subdomains),
so they match the original PDF URL and never the viewer URL that merely embeds
it. `file://` PDFs have no headers and are handled through `webNavigation`
unless interception is off. "Open in browser's PDF viewer" adds a one‑time
session `allow` rule.

Trade‑offs and cases that cannot be classified reliably:

* Respecting `Content-Disposition` requires asking the server first. In Smart
  mode an inline PDF therefore costs one aborted navigation (headers only, body
  discarded) plus the viewer's own fetch. Attachments are requested exactly
  once. Some sites only serve the PDF to that first navigation – single‑use
  download links, or sign‑in cookies that are not sent along with the
  extension's fetch (e.g. OneDrive/SharePoint links from Outlook when
  third‑party cookies are blocked). When the viewer's request comes back with
  anything other than a PDF (a sign‑in page, say) it hands the URL back to the
  browser with a one‑time bypass so the browser's own viewer shows the file;
  add the site to the exclusions to skip the detour altogether.
* Responses to **POST** forms are never redirected (the viewer can only GET);
  the browser's own viewer shows them.
* `application/octet-stream` (or any other non‑PDF type) is never intercepted
  even if the URL ends in `.pdf` – the browser downloads it, as the server
  implied.
* `<a download>`, `fetch()`/XHR and `blob:` URLs are not navigations and are
  never intercepted; a page that fetches a PDF itself stays in control.
* Smart/Always modes need Edge/Chrome 128 or newer (`minimum_chrome_version`).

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
box and type the new text on top. The replacement uses the PDF standard fonts
(Helvetica, Times, Courier), which every viewer has built in, so nothing needs
to be embedded.
