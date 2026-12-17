import { el } from '../shared/dom';
import { createStampEditor } from '../shared/stamp-editor';
import { BUILTIN_STAMPS, renderStamp, type RenderedStamp } from '../shared/stamps';
import { getCustomStamps, getHiddenBuiltinStamps, getSettings, saveCustomStamps, uid } from '../shared/storage';
import type { StampTemplate } from '../shared/types';
import { openDialog, promptDialog, toast } from './ui';

export async function listAvailableStamps(): Promise<StampTemplate[]> {
  const [custom, hidden] = await Promise.all([getCustomStamps(), getHiddenBuiltinStamps()]);
  return [...BUILTIN_STAMPS.filter((s) => !hidden.includes(s.id)), ...custom];
}

/** Lets the user pick a stamp; returns the rendered (dated) image to place. */
export async function openStampDialog(): Promise<RenderedStamp | undefined> {
  const settings = await getSettings();
  const h = openDialog<RenderedStamp>('Add stamp', { width: '640px' });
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
          const c = await promptDialog(`${tpl.label} – comment`, 'Comment / reason (optional)', '', true);
          if (c === null) return;
          comment = c;
        }
        h.close(renderStamp({ template: tpl, settings, comment, now: new Date() }));
      });
      grid.append(item);
    }
    if (!stamps.length) grid.append(el('p', { class: 'muted', text: 'No stamps available. Create one below or re-enable the defaults in Settings.' }));
  };

  if (!settings.userName) {
    h.body.append(
      el('p', { class: 'muted', style: 'margin-top:0' }, [
        'Tip: set your name in ',
        el('a', { href: '#', text: 'Settings', onclick: (e: Event) => { e.preventDefault(); chrome.runtime.openOptionsPage(); } }),
        ' so it appears on approval stamps.',
      ]),
    );
  }
  h.body.append(grid);

  const newBtn = el('button', { text: '+ New custom stamp' });
  newBtn.addEventListener('click', async () => {
    const created = await openStampEditorDialog();
    if (created) {
      const list = await getCustomStamps();
      list.push(created);
      await saveCustomStamps(list);
      toast('Stamp saved');
      await buildGrid();
    }
  });
  const manage = el('button', { text: 'Manage stamps…' });
  manage.addEventListener('click', () => chrome.runtime.openOptionsPage());
  h.footer.append(newBtn, manage, el('div', { style: 'flex:1' }), el('button', { text: 'Cancel', onclick: () => h.close() }));

  await buildGrid();
  return h.result;
}

function describe(tpl: StampTemplate): string {
  const bits: string[] = [];
  if (tpl.showName) bits.push('name');
  if (tpl.showDateTime) bits.push('date/time');
  if (tpl.askComment) bits.push('comment');
  return bits.length ? `Dynamic: ${bits.join(', ')}` : 'Static';
}

/** Dialog wrapper around the stamp editor; resolves with the template or undefined. */
export async function openStampEditorDialog(initial?: StampTemplate): Promise<StampTemplate | undefined> {
  const settings = await getSettings();
  const tpl: StampTemplate = initial ?? {
    id: uid(),
    label: 'CUSTOM',
    color: '#1a73e8',
    shape: 'rounded',
    showName: false,
    showDateTime: true,
    askComment: false,
  };
  const h = openDialog<StampTemplate>(initial ? 'Edit stamp' : 'New custom stamp', { width: '520px' });
  const editor = createStampEditor(tpl, settings);
  h.body.append(editor.root);
  const save = el('button', { class: 'primary', text: 'Save' });
  save.addEventListener('click', () => {
    const v = editor.value();
    if (!v.label.trim()) return toast('Enter the stamp text', 'error');
    h.close({ ...v, builtin: false });
  });
  h.footer.append(el('button', { text: 'Cancel', onclick: () => h.close() }), save);
  return h.result;
}
