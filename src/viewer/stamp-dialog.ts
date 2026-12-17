import { el } from '../shared/dom';
import { t } from '../shared/i18n';
import { createStampEditor } from '../shared/stamp-editor';
import { getBuiltinStamps, renderStamp, type RenderedStamp } from '../shared/stamps';
import { getCustomStamps, getHiddenBuiltinStamps, getSettings, saveCustomStamps, uid } from '../shared/storage';
import type { StampTemplate } from '../shared/types';
import { openDialog, promptDialog, toast } from './ui';

export async function listAvailableStamps(): Promise<StampTemplate[]> {
  const [custom, hidden] = await Promise.all([getCustomStamps(), getHiddenBuiltinStamps()]);
  return [...getBuiltinStamps().filter((s) => !hidden.includes(s.id)), ...custom];
}

/** Lets the user pick a stamp; returns the rendered (dated) image to place. */
export async function openStampDialog(): Promise<RenderedStamp | undefined> {
  const settings = await getSettings();
  const h = openDialog<RenderedStamp>(t('stampDialogTitle'), { width: '640px' });
  const grid = el('div', { class: 'stamp-grid' });

  const buildGrid = async () => {
    grid.innerHTML = '';
    const stamps = await listAvailableStamps();
    const now = new Date();
    for (const tpl of stamps) {
      const preview = renderStamp({ template: tpl, settings, now }, 2);
      const item = el('div', { class: 'stamp-item', title: tpl.label }, [
        el('img', { src: preview.dataUrl, alt: tpl.label }),
        el('div', { class: 'label', text: describe(tpl) }),
      ]);
      item.addEventListener('click', async () => {
        let comment: string | undefined;
        if (tpl.askComment) {
          const c = await promptDialog(t('stampCommentTitle', tpl.label), t('stampCommentLabel'), '', true);
          if (c === null) return;
          comment = c;
        }
        h.close(renderStamp({ template: tpl, settings, comment, now: new Date() }));
      });
      grid.append(item);
    }
    if (!stamps.length) grid.append(el('p', { class: 'muted', text: t('stampNone') }));
  };

  if (!settings.userName) {
    h.body.append(
      el('p', { class: 'muted', style: 'margin-top:0' }, [
        t('stampNameTipBefore'),
        el('a', { href: '#', text: t('settings'), onclick: (e: Event) => { e.preventDefault(); chrome.runtime.openOptionsPage(); } }),
        t('stampNameTipAfter'),
      ]),
    );
  }
  h.body.append(grid);

  const newBtn = el('button', { text: t('stampNew') });
  newBtn.addEventListener('click', async () => {
    const created = await openStampEditorDialog();
    if (created) {
      const list = await getCustomStamps();
      list.push(created);
      await saveCustomStamps(list);
      toast(t('stampSaved'));
      await buildGrid();
    }
  });
  const manage = el('button', { text: t('stampManage') });
  manage.addEventListener('click', () => chrome.runtime.openOptionsPage());
  h.footer.append(newBtn, manage, el('div', { style: 'flex:1' }), el('button', { text: t('cancel'), onclick: () => h.close() }));

  await buildGrid();
  return h.result;
}

function describe(tpl: StampTemplate): string {
  const bits: string[] = [];
  if (tpl.showName) bits.push(t('stampFieldName'));
  if (tpl.showDateTime) bits.push(t('stampFieldDateTime'));
  if (tpl.askComment) bits.push(t('stampFieldComment'));
  return bits.length ? t('stampDynamic', bits.join(', ')) : t('stampStatic');
}

/** Dialog wrapper around the stamp editor; resolves with the template or undefined. */
export async function openStampEditorDialog(initial?: StampTemplate): Promise<StampTemplate | undefined> {
  const settings = await getSettings();
  const tpl: StampTemplate = initial ?? {
    id: uid(),
    label: t('stampDefaultLabel'),
    color: '#1a73e8',
    shape: 'rounded',
    showName: false,
    showDateTime: true,
    askComment: false,
  };
  const h = openDialog<StampTemplate>(initial ? t('stampEditTitle') : t('stampNewTitle'), { width: '520px' });
  const editor = createStampEditor(tpl, settings);
  h.body.append(editor.root);
  const save = el('button', { class: 'primary', text: t('save') });
  save.addEventListener('click', () => {
    const v = editor.value();
    if (!v.label.trim()) return toast(t('stampEnterText'), 'error');
    h.close({ ...v, builtin: false });
  });
  h.footer.append(el('button', { text: t('cancel'), onclick: () => h.close() }), save);
  return h.result;
}
