# Privacy Policy – PDF Studio

_Last updated: 31 December 2026_

PDF Studio is a browser extension for viewing, filling, signing, stamping, merging, summarising and printing PDF files. It is designed to work **entirely on your device**.

## What the extension does with your data

| Data | What happens | Leaves your device? |
| --- | --- | --- |
| **PDF files you open** (from a website, a local file, drag & drop or the file picker) | Downloaded by your browser and rendered inside the extension. Edits (form values, text, check marks, signatures, stamps) are applied locally when you save or print. | **No.** The file is fetched only from the location you opened it from and is never sent anywhere else. |
| **Signatures, custom stamps, settings** (your name, date format, language, preferences) | Stored in the extension's local storage (`chrome.storage.local`) on your device. | **No.** They are not synced or uploaded. |
| **Document text for AI summaries** | Only when you click **Summary**. If your browser offers a built‑in on‑device AI model (Edge/Chrome Prompt or Summarizer API), the text is processed locally by the browser. If you have configured an external, OpenAI‑compatible endpoint in Settings, the extracted text of the document is sent to **that endpoint of your choice** together with the API key you entered. | **Only if you configure an external endpoint, and only when you request a summary.** You choose the provider; their privacy terms apply. Nothing is sent by default. |
| **API key for an external AI endpoint** | Stored in the extension's local storage on your device and sent only to the endpoint you configured. | Only to the endpoint you configured. |
| **Fonts installed on your computer** | Only when you use **Whiteout & type over** on text whose font is embedded in the PDF, and only after you allow it in the browser's one‑time prompt: the extension asks the browser for *that specific font* (by name) so the replacement text can use the genuine font. The font file is read into memory, its embedding licence is checked, and a subset is embedded in the PDF you save. Nothing is stored and the list of installed fonts is never enumerated. You can decline the prompt; a bundled look‑alike font is used instead. | **No.** |
| **Browsing activity** | To open PDFs automatically, the extension checks whether a page you navigate to is a PDF (URL ending in `.pdf`, or `Content-Type: application/pdf`). This check happens locally and is not recorded. | **No.** |

## What the extension does **not** do

- No analytics, telemetry, tracking, advertising or crash reporting.
- No accounts, no servers operated by the developer, no data collection of any kind.
- No remote code: all code ships inside the extension package and is reviewed by the store.

## Permissions explained

| Permission | Why it is needed |
| --- | --- |
| Access to all websites (`<all_urls>`), `declarativeNetRequest`, `webNavigation` | To open PDFs from any website in PDF Studio instead of the default viewer (via declarative browser rules – the extension does not read your traffic), and to load the PDF you opened. PDFs a website marks as a download are left to the browser. You can exclude websites or turn interception off in the popup or Settings. |
| `storage` | To save your settings, signatures and stamps locally. |
| `contextMenus` | For the “Open link in PDF Studio” right‑click menu entry. |
| Local fonts (browser prompt, not a manifest permission) | Optional; see “Fonts installed on your computer” above. |

## Your control

- Interception of PDFs can be limited per website or disabled at any time (popup or Settings → PDF handling).
- Signatures, stamps and the AI API key can be deleted in Settings.
- Removing the extension deletes all locally stored data.

## Contact

Questions or concerns: open an issue at <https://github.com/Shade1982/pdf-plugin/issues>.

---

# Privacybeleid – PDF Studio (Nederlands)

PDF Studio is een browserextensie voor het bekijken, invullen, ondertekenen, stempelen, samenvoegen, samenvatten en printen van PDF‑bestanden. De extensie werkt **volledig op je eigen apparaat**.

- **PDF‑bestanden** die je opent worden alleen opgehaald van de locatie waar je ze opent en nooit ergens anders naartoe gestuurd. Bewerkingen worden lokaal toegepast.
- **Handtekeningen, eigen stempels en instellingen** worden lokaal opgeslagen in de opslag van de extensie en niet gesynchroniseerd of geüpload.
- **AI‑samenvattingen**: alleen wanneer je op *Samenvatting* klikt. Met de ingebouwde AI van de browser blijft de tekst op je apparaat. Alleen als je zelf een extern (OpenAI‑compatibel) eindpunt hebt ingesteld, wordt de tekst van het document – samen met de door jou ingevoerde API‑sleutel – naar **dat door jou gekozen eindpunt** gestuurd. Standaard wordt niets verzonden.
- **Geen** analytics, telemetrie, tracking, advertenties of accounts. Geen servers van de ontwikkelaar.
- **Machtigingen**: toegang tot websites en netwerkverzoeken is nodig om PDF‑links op elke website te herkennen en in PDF Studio te openen (uit te schakelen in de pop‑up of instellingen); `storage` voor lokale instellingen; `contextMenus` voor de rechtermuisknop‑optie.
- Verwijderen van de extensie verwijdert alle lokaal opgeslagen gegevens.

Vragen: <https://github.com/Shade1982/pdf-plugin/issues>.
