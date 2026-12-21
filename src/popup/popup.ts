import { $ } from '../shared/dom';
import { initI18n, localizeDom } from '../shared/i18n';
import { putHandoff } from '../shared/handoff';
import { sendToBackground, viewerUrl } from '../shared/messages';
import { isPdfHandlingMode } from '../shared/pdf-handling';
import { getSettings, saveSettings } from '../shared/storage';

const fileInput = $<HTMLInputElement>('fileInput');

$('open').addEventListener('click', () => {
  fileInput.value = '';
  fileInput.click();
});
fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  const id = await putHandoff(file.name, new Uint8Array(await file.arrayBuffer()));
  await sendToBackground({ type: 'open-viewer', docId: id });
  window.close();
});

$('openTab').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url || !/^https?:|^file:/.test(tab.url)) return;
  await chrome.tabs.update(tab.id, { url: viewerUrl({ url: tab.url }) });
  window.close();
});

$('merge').addEventListener('click', async () => {
  await chrome.tabs.create({ url: `${viewerUrl()}#merge` });
  window.close();
});

$('viewer').addEventListener('click', async () => {
  await chrome.tabs.create({ url: viewerUrl() });
  window.close();
});

$('options').addEventListener('click', () => chrome.runtime.openOptionsPage());

const pdfMode = $<HTMLSelectElement>('pdfMode');
pdfMode.addEventListener('change', async () => {
  if (!isPdfHandlingMode(pdfMode.value)) return;
  await saveSettings({ pdfMode: pdfMode.value });
});

void (async () => {
  await initI18n();
  localizeDom();
  const settings = await getSettings();
  pdfMode.value = settings.pdfMode;
  $('version').textContent = `v${chrome.runtime.getManifest().version}`;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  ($('openTab') as HTMLButtonElement).disabled = !tab?.url || !/^https?:|^file:/.test(tab.url);
})();
