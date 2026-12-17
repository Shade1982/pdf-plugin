import { builtinProvider, customProvider } from '../ai/providers';
import { $, el } from '../shared/dom';
import { BUILTIN_STAMPS, renderStamp } from '../shared/stamps';
import {
  getCustomStamps,
  getHiddenBuiltinStamps,
  getSettings,
  getSignatures,
  removeSignature,
  saveCustomStamps,
  saveHiddenBuiltinStamps,
  saveSettings,
} from '../shared/storage';
import type { Settings, StampTemplate } from '../shared/types';
import { openStampEditorDialog } from '../viewer/stamp-dialog';
import { confirmDialog, toast } from '../viewer/ui';

let settings: Settings;

// ---------- General ----------

function bindText(id: string, key: keyof Settings) {
  const input = $<HTMLInputElement>(id);
  input.value = String(settings[key]);
  input.addEventListener('change', async () => {
    settings = await saveSettings({ [key]: input.value } as Partial<Settings>);
    toast('Saved');
    void renderStamps();
  });
}
function bindSelect(id: string, key: keyof Settings) {
  const input = $<HTMLSelectElement>(id);
  input.value = String(settings[key]);
  input.addEventListener('change', async () => {
    settings = await saveSettings({ [key]: input.value } as Partial<Settings>);
    toast('Saved');
    void renderStamps();
    updateAiVisibility();
  });
}
function bindCheck(id: string, key: keyof Settings) {
  const input = $<HTMLInputElement>(id);
  input.checked = Boolean(settings[key]);
  input.addEventListener('change', async () => {
    settings = await saveSettings({ [key]: input.checked } as Partial<Settings>);
    toast('Saved');
    void renderStamps();
  });
}

// ---------- Stamps ----------

async function renderStamps() {
  const list = $('stampList');
  list.innerHTML = '';
  const [custom, hidden] = await Promise.all([getCustomStamps(), getHiddenBuiltinStamps()]);
  const now = new Date();

  for (const tpl of BUILTIN_STAMPS) {
    const isHidden = hidden.includes(tpl.id);
    const img = renderStamp({ template: tpl, settings, now, comment: tpl.askComment ? 'Comment…' : '' }, 2);
    const toggle = el('button', { text: isHidden ? 'Show' : 'Hide' });
    toggle.addEventListener('click', async () => {
      const next = isHidden ? hidden.filter((h) => h !== tpl.id) : [...hidden, tpl.id];
      await saveHiddenBuiltinStamps(next);
      void renderStamps();
    });
    list.append(
      el('div', { class: `stamp-row ${isHidden ? 'hidden-stamp' : ''}` }, [
        el('img', { src: img.dataUrl, alt: tpl.label }),
        el('div', { class: 'controls' }, [el('span', { text: 'Built-in' }), el('div', { class: 'buttons' }, [toggle])]),
      ]),
    );
  }

  for (const tpl of custom) {
    const img = renderStamp({ template: tpl, settings, now, comment: tpl.askComment ? 'Comment…' : '' }, 2);
    const edit = el('button', { text: 'Edit' });
    edit.addEventListener('click', async () => {
      const updated = await openStampEditorDialog(tpl);
      if (!updated) return;
      const all = await getCustomStamps();
      await saveCustomStamps(all.map((s) => (s.id === tpl.id ? updated : s)));
      void renderStamps();
    });
    const del = el('button', { text: 'Delete', class: 'danger' });
    del.addEventListener('click', async () => {
      if (!(await confirmDialog('Delete stamp', `Delete the "${tpl.label}" stamp?`, 'Delete'))) return;
      const all = await getCustomStamps();
      await saveCustomStamps(all.filter((s) => s.id !== tpl.id));
      void renderStamps();
    });
    list.append(
      el('div', { class: 'stamp-row' }, [
        el('img', { src: img.dataUrl, alt: tpl.label }),
        el('div', { class: 'controls' }, [el('span', { text: 'Custom' }), el('div', { class: 'buttons' }, [edit, del])]),
      ]),
    );
  }
}

$('addStamp').addEventListener('click', async () => {
  const created = await openStampEditorDialog();
  if (!created) return;
  const all = await getCustomStamps();
  all.push(created);
  await saveCustomStamps(all);
  toast('Stamp saved');
  void renderStamps();
});

// ---------- Signatures ----------

async function renderSignatures() {
  const grid = $('signatureList');
  grid.innerHTML = '';
  const sigs = await getSignatures();
  $('noSignatures').classList.toggle('hidden', sigs.length > 0);
  for (const s of sigs) {
    const rm = el('button', { class: 'remove danger', text: '✕', title: 'Delete' });
    rm.addEventListener('click', async () => {
      await removeSignature(s.id);
      void renderSignatures();
    });
    grid.append(
      el('div', { class: 'saved-item', style: 'cursor:default' }, [
        el('img', { src: s.dataUrl, alt: s.name }),
        el('div', { class: 'name', text: `${s.name}${s.kind === 'initials' ? ' (initials)' : ''}` }),
        rm,
      ]),
    );
  }
}

// ---------- AI ----------

function updateAiVisibility() {
  $('customAi').classList.toggle('hidden', settings.aiProvider === 'builtin');
}

async function showBuiltinStatus() {
  const ok = await builtinProvider.available(settings);
  $('builtinStatus').textContent = ok
    ? '✅ Built-in browser AI detected (Prompt / Summarizer API).'
    : 'ℹ️ Built-in browser AI not detected in this browser. In Edge/Chrome Canary enable it via edge://flags or chrome://flags ("Prompt API for Gemini Nano" / "Summarization API"), otherwise configure an endpoint below.';
}

$('testAi').addEventListener('click', async () => {
  const out = $('testResult');
  out.textContent = 'Testing…';
  try {
    const r = await customProvider.summarize(
      { text: 'This is a connectivity test. Reply with the single word OK.', title: 'test' },
      { ...settings, aiEndpoint: $<HTMLInputElement>('aiEndpoint').value, aiModel: $<HTMLInputElement>('aiModel').value, aiApiKey: $<HTMLInputElement>('aiApiKey').value },
    );
    out.textContent = `✅ Connected (${r.provider}).`;
  } catch (e) {
    out.textContent = `❌ ${(e as Error).message}`;
  }
});

// ---------- Boot ----------

void (async () => {
  settings = await getSettings();
  bindText('userName', 'userName');
  bindSelect('dateFormat', 'dateFormat');
  bindCheck('includeTime', 'includeTime');
  bindSelect('defaultZoom', 'defaultZoom');
  bindCheck('interceptPdfs', 'interceptPdfs');
  bindSelect('aiProvider', 'aiProvider');
  bindText('aiEndpoint', 'aiEndpoint');
  bindText('aiModel', 'aiModel');
  bindText('aiApiKey', 'aiApiKey');
  updateAiVisibility();
  await Promise.all([renderStamps(), renderSignatures(), showBuiltinStatus()]);
})();
