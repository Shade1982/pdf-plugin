# Privacy Policy – PDF Studio

_Last updated: 31 December 2026_

PDF Studio is a browser extension for viewing, filling, signing, stamping, merging, summarising and printing PDF files. It is designed to work **entirely on your device**.

## What the extension does with your data

| Data | What happens | Leaves your device? |
| --- | --- | --- |
| **PDF files you open** (from a website, a local file, drag & drop or the file picker) | Downloaded by your browser and rendered inside the extension. Edits (form values, text, check marks, signatures, stamps) are applied locally when you save or print. | **No.** The file is fetched only from the location you opened it from and is never sent anywhere else. |
| **Settings and custom stamps** (your name, date format, language, preferences, AI endpoint and key) | Stored in the extension's storage area that follows your browser profile (`chrome.storage.sync`). If you are signed in to the browser with sync turned on, the browser copies them to your other computers the same way it syncs bookmarks; otherwise they stay on this device. | **Only through your browser's own profile sync, if you have enabled it.** The extension never sends them anywhere itself. |
| **Signatures and initials** (images) | Stored in the extension's local storage (`chrome.storage.local`) on your device. | **No.** They are not synced or uploaded. |
| **Document text for AI summaries** | Only when you click **Summary**. If your browser offers a built‑in on‑device AI model (Edge/Chrome Prompt or Summarizer API), the text is processed locally by the browser. If you have configured an external, OpenAI‑compatible endpoint in Settings, the extracted text of the document is sent to **that endpoint of your choice** together with the API key you entered. | **Only if you configure an external endpoint, and only when you request a summary.** You choose the provider; their privacy terms apply. Nothing is sent by default. |
| **API key for an external AI endpoint** | Stored with the other settings (see above; synced by the browser only if you enabled profile sync) and sent only to the endpoint you configured. | Only to the endpoint you configured. |
| **Edits embedded in saved files** | With *Keep edits editable* (on by default, Settings → Saving) a PDF you save also contains your edits and a copy of the document as it was before they were drawn, so PDF Studio can reopen it for editing. This stays inside the file you save; redacted content is not in that copy. Turn the setting off if you do not want saved files to carry this. | **No** (it is part of the file you save and share). |
| **Fonts installed on your computer** | Only when you use **Whiteout & type over** on text whose font is embedded in the PDF, or choose *Installed font…* in the text tool, and only after you allow it in the browser's one‑time prompt: for whiteout the extension asks the browser for *that specific font* (by name); the font picker lists your installed font families so you can choose one. The font file is read into memory, its embedding licence is checked, and a subset is embedded in the PDF you save. Nothing is stored; the font list is only read when you open the font picker. You can decline the prompt; a bundled look‑alike font is used instead. | **No.** |
| **Browsing activity** | To open PDFs automatically, the extension checks whether a page you navigate to is a PDF (URL ending in `.pdf`, or `Content-Type: application/pdf`). This check happens locally and is not recorded. | **No.** |

## What the extension does **not** do

- No analytics, telemetry, tracking, advertising or crash reporting.
- No accounts, no servers operated by the developer, no data collection of any kind.
- No remote code: all code ships inside the extension package and is reviewed by the store.

## Permissions explained

| Permission | Why it is needed |
| --- | --- |
| Access to all websites (`<all_urls>`), `declarativeNetRequest`, `webNavigation` | To open PDFs from any website in PDF Studio instead of the default viewer (via declarative browser rules – the extension does not read your traffic), and to load the PDF you opened. PDFs a website marks as a download are left to the browser. You can exclude websites or turn interception off in the popup or Settings. |
| `storage` | To save your settings and stamps (following your browser profile) and your signatures (this device only). |
| `contextMenus` | For the “Open link in PDF Studio” right‑click menu entry. |
| Local fonts (browser prompt, not a manifest permission) | Optional; see “Fonts installed on your computer” above. |

## Your control

- Interception of PDFs can be limited per website or disabled at any time (popup or Settings → PDF handling).
- Signatures, stamps and the AI API key can be deleted in Settings.
- Removing the extension deletes all locally stored data; synced settings are removed from the profile when the extension is removed from the browser's sync set.

## Contact

Questions or concerns: open an issue at <https://github.com/Shade1982/pdf-plugin/issues>.

---

# Privacybeleid – PDF Studio (Nederlands)

PDF Studio is een browserextensie voor het bekijken, invullen, ondertekenen, stempelen, samenvoegen, samenvatten en printen van PDF‑bestanden. De extensie werkt **volledig op je eigen apparaat**.

- **PDF‑bestanden** die je opent worden alleen opgehaald van de locatie waar je ze opent en nooit ergens anders naartoe gestuurd. Bewerkingen worden lokaal toegepast.
- **Instellingen en eigen stempels** (naam, datumnotatie, taal, voorkeuren, AI‑eindpunt en ‑sleutel) staan in de opslag van de extensie die je browserprofiel volgt: ben je in de browser aangemeld met synchronisatie aan, dan neemt de browser ze mee naar je andere computers (zoals bladwijzers); anders blijven ze op dit apparaat. De extensie stuurt ze zelf nergens heen. **Handtekeningen en parafen** (afbeeldingen) blijven altijd lokaal op dit apparaat en worden niet gesynchroniseerd of geüpload.
- **AI‑samenvattingen**: alleen wanneer je op *Samenvatting* klikt. Met de ingebouwde AI van de browser blijft de tekst op je apparaat. Alleen als je zelf een extern (OpenAI‑compatibel) eindpunt hebt ingesteld, wordt de tekst van het document – samen met de door jou ingevoerde API‑sleutel – naar **dat door jou gekozen eindpunt** gestuurd. Standaard wordt niets verzonden.
- **Geen** analytics, telemetrie, tracking, advertenties of accounts. Geen servers van de ontwikkelaar.
- **Machtigingen**: toegang tot websites en netwerkverzoeken is nodig om PDF‑links op elke website te herkennen en in PDF Studio te openen (uit te schakelen in de pop‑up of instellingen); `storage` voor instellingen (via je browserprofiel) en handtekeningen (alleen dit apparaat); `contextMenus` voor de rechtermuisknop‑optie.
- Verwijderen van de extensie verwijdert alle lokaal opgeslagen gegevens.

Vragen: <https://github.com/Shade1982/pdf-plugin/issues>.
