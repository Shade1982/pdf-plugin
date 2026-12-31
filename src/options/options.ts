import { builtinProvider, customProvider } from '../ai/providers';
import { $, el } from '../shared/dom';
import { initI18n, localizeDom, t } from '../shared/i18n';
import { isPdfHandlingMode, normalizeExclusion, sameExclusion } from '../shared/pdf-handling';
import { placeSize, ptToMm } from '../shared/signature';
import { getBuiltinStamps, renderStamp } from '../shared/stamps';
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
    toast(t('saved'));
    void renderStamps();
  });
}
function bindSelect(id: string, key: keyof Settings) {
  const input = $<HTMLSelectElement>(id);
  input.value = String(settings[key]);
  input.addEventListener('change', async () => {
    settings = await saveSettings({ [key]: input.value } as Partial<Settings>);
    if (key === 'language') return location.reload();
    toast(t('saved'));
    void renderStamps();
    updateAiVisibility();
  });
}
function bindCheck(id: string, key: keyof Settings) {
  const input = $<HTMLInputElement>(id);
  input.checked = Boolean(settings[key]);
  input.addEventListener('change', async () => {
    settings = await saveSettings({ [key]: input.checked } as Partial<Settings>);
    toast(t('saved'));
    void renderStamps();
  });
}

// ---------- PDF handling ----------

function updateFramesVisibility() {
  const smart = settings.pdfMode === 'smart';
  $('interceptFramesRow').classList.toggle('hidden', !smart);
  $('interceptFramesHelp').classList.toggle('hidden', !smart);
}

function bindPdfMode() {
  const radios = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="pdfMode"]'));
  for (const r of radios) {
    r.checked = r.value === settings.pdfMode;
    r.addEventListener('change', async () => {
      if (!r.checked || !isPdfHandlingMode(r.value)) return;
      settings = await saveSettings({ pdfMode: r.value });
      updateFramesVisibility();
      toast(t('saved'));
    });
  }
  bindCheck('interceptFrames', 'interceptFrames');
  updateFramesVisibility();
}

function renderExclusions() {
  const list = $('exclusionList');
  list.innerHTML = '';
  $('noExclusions').classList.toggle('hidden', settings.excludedSites.length > 0);
  for (const x of settings.excludedSites) {
    const rm = el('button', { class: 'danger', text: t('remove') });
    rm.addEventListener('click', async () => {
      settings = await saveSettings({ excludedSites: settings.excludedSites.filter((y) => !sameExclusion(x, y)) });
      renderExclusions();
    });
    list.append(
      el('li', {}, [
        el('span', {}, [
          el('span', { text: x.includeSubdomains ? `*.${x.host}` : x.host }),
          el('span', { class: 'scope', text: x.includeSubdomains ? t('optExclusionWithSubdomains') : t('optExclusionExactHost') }),
        ]),
        rm,
      ]),
    );
  }
}

$('exclusionForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const hostInput = $<HTMLInputElement>('exclusionHost');
  const subInput = $<HTMLInputElement>('exclusionSubdomains');
  const err = $('exclusionError');
  const entry = normalizeExclusion(hostInput.value, subInput.checked);
  if (!entry) {
    err.textContent = t('optExclusionInvalid');
    err.classList.remove('hidden');
    return;
  }
  if (settings.excludedSites.some((x) => sameExclusion(x, entry))) {
    err.textContent = t('optExclusionExists', entry.host);
    err.classList.remove('hidden');
    return;
  }
  err.classList.add('hidden');
  settings = await saveSettings({ excludedSites: [...settings.excludedSites, entry] });
  hostInput.value = '';
  subInput.checked = false;
  renderExclusions();
  toast(t('saved'));
});

// ---------- Stamps ----------

async function renderStamps() {
  const list = $('stampList');
  list.innerHTML = '';
  const [custom, hidden] = await Promise.all([getCustomStamps(), getHiddenBuiltinStamps()]);
  const now = new Date();

  for (const tpl of getBuiltinStamps()) {
    const isHidden = hidden.includes(tpl.id);
    const img = renderStamp({ template: tpl, settings, now, comment: tpl.askComment ? t('stampCommentPreview') : '' }, 2);
    const toggle = el('button', { text: isHidden ? t('stampShow') : t('stampHide') });
    toggle.addEventListener('click', async () => {
      const next = isHidden ? hidden.filter((h) => h !== tpl.id) : [...hidden, tpl.id];
      await saveHiddenBuiltinStamps(next);
      void renderStamps();
    });
    list.append(
      el('div', { class: `stamp-row ${isHidden ? 'hidden-stamp' : ''}` }, [
        el('img', { src: img.dataUrl, alt: tpl.label }),
        el('div', { class: 'controls' }, [el('span', { text: t('stampBuiltin') }), el('div', { class: 'buttons' }, [toggle])]),
      ]),
    );
  }

  for (const tpl of custom) {
    const img = renderStamp({ template: tpl, settings, now, comment: tpl.askComment ? t('stampCommentPreview') : '' }, 2);
    const edit = el('button', { text: t('edit') });
    edit.addEventListener('click', async () => {
      const updated = await openStampEditorDialog(tpl);
      if (!updated) return;
      const all = await getCustomStamps();
      await saveCustomStamps(all.map((s) => (s.id === tpl.id ? updated : s)));
      void renderStamps();
    });
    const del = el('button', { text: t('delete'), class: 'danger' });
    del.addEventListener('click', async () => {
      if (!(await confirmDialog(t('delete'), t('stampDeleteConfirm', tpl.label), t('delete')))) return;
      const all = await getCustomStamps();
      await saveCustomStamps(all.filter((s) => s.id !== tpl.id));
      void renderStamps();
    });
    list.append(
      el('div', { class: 'stamp-row' }, [
        el('img', { src: img.dataUrl, alt: tpl.label }),
        el('div', { class: 'controls' }, [el('span', { text: t('stampCustom') }), el('div', { class: 'buttons' }, [edit, del])]),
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
  toast(t('stampSaved'));
  void renderStamps();
});

// ---------- Signatures ----------

async function renderSignatures() {
  const grid = $('signatureList');
  grid.innerHTML = '';
  const sigs = await getSignatures();
  $('noSignatures').classList.toggle('hidden', sigs.length > 0);
  for (const s of sigs) {
    const rm = el('button', { class: 'remove danger', text: '✕', title: t('delete') });
    rm.addEventListener('click', async () => {
      await removeSignature(s.id);
      void renderSignatures();
    });
    grid.append(
      el('div', { class: 'saved-item', style: 'cursor:default' }, [
        el('img', { src: s.dataUrl, alt: s.name }),
        el('div', { class: 'name', text: `${s.name}${s.kind === 'initials' ? ` ${t('sigInitialsSuffix')}` : ''}` }),
        el('div', { class: 'name muted', text: s.placeWidth === undefined ? t('sigSizeDefault') : t('sigWidthMm', Math.round(ptToMm(placeSize(s).width))) }),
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
    ? t('optAiBuiltinOk')
    : t('optAiBuiltinMissing');
}

$('testAi').addEventListener('click', async () => {
  const out = $('testResult');
  out.textContent = t('optAiTesting');
  try {
    const r = await customProvider.summarize(
      { text: 'This is a connectivity test. Reply with the single word OK.', title: 'test' },
      { ...settings, aiEndpoint: $<HTMLInputElement>('aiEndpoint').value, aiModel: $<HTMLInputElement>('aiModel').value, aiApiKey: $<HTMLInputElement>('aiApiKey').value },
    );
    out.textContent = t('optAiTestOk', r.provider);
  } catch (e) {
    out.textContent = t('optAiTestFail', (e as Error).message);
  }
});

// ---------- Boot ----------

void (async () => {
  settings = await getSettings();
  await initI18n();
  localizeDom();
  bindSelect('language', 'language');
  bindText('userName', 'userName');
  bindSelect('dateFormat', 'dateFormat');
  bindCheck('includeTime', 'includeTime');
  bindCheck('keepEditable', 'keepEditable');
  bindCheck('stripHiddenInfo', 'stripHiddenInfo');
  bindSelect('defaultZoom', 'defaultZoom');
  bindPdfMode();
  renderExclusions();
  bindSelect('aiProvider', 'aiProvider');
  bindText('aiEndpoint', 'aiEndpoint');
  bindText('aiModel', 'aiModel');
  bindText('aiApiKey', 'aiApiKey');
  updateAiVisibility();
  await Promise.all([renderStamps(), renderSignatures(), showBuiltinStatus()]);
})();
