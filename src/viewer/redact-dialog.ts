import { el } from '../shared/dom';
import { t } from '../shared/i18n';
import type { RedactionSummary } from '../pdf/edit';
import { PATTERNS, type PatternDef } from '../shared/patterns';
import type { Matcher, PageMatch } from './search';
import { openDialog } from './ui';

/**
 * "Redact by pattern": pick categories, scan the document, review the matches
 * (each can be unticked), and return the ones to mark. Null when cancelled.
 */
export async function openPatternDialog(find: (m: Matcher) => Promise<PageMatch[]>): Promise<PageMatch[] | null> {
  const h = openDialog<PageMatch[] | null>(t('redactPatterns'), { width: '560px' });
  h.body.append(el('p', { class: 'muted', text: t('redactPatternsHelp') }));
  const checks = new Map<PatternDef, HTMLInputElement>();
  const picker = el('div', { class: 'pattern-picker' });
  for (const p of PATTERNS) {
    const input = el('input', { type: 'checkbox' });
    input.checked = p.id !== 'date' && p.id !== 'phone';
    checks.set(p, input);
    picker.append(el('label', { class: 'row' }, [input, el('span', { text: t(p.label) })]));
  }
  const custom = el('input', { type: 'text', placeholder: t('redactPatternCustom'), style: 'width:100%' });
  picker.append(el('label', { class: 'row' }, [el('span', { text: t('redactPatternCustomLabel') }), custom]));
  h.body.append(picker);
  const results = el('div', { class: 'pattern-results' });
  h.body.append(results);
  const scanBtn = el('button', { class: 'primary', text: t('redactPatternsScan') });
  const applyBtn = el('button', { class: 'primary', text: t('redactPatternsApply') });
  applyBtn.disabled = true;
  h.footer.append(el('button', { text: t('cancel'), onclick: () => h.close(null) }), scanBtn, applyBtn);

  let found: Array<{ match: PageMatch; label: string; input: HTMLInputElement }> = [];
  scanBtn.addEventListener('click', async () => {
    scanBtn.disabled = true;
    results.textContent = t('redactPatternsScanning');
    found = [];
    try {
      const matchers: Array<{ label: string; matcher: Matcher }> = [];
      for (const [p, input] of checks) if (input.checked) matchers.push({ label: t(p.label), matcher: { kind: 'regex', regex: p.regex, validate: p.validate } });
      if (custom.value.trim()) matchers.push({ label: custom.value.trim(), matcher: { kind: 'literal', query: custom.value.trim(), wholeWord: false } });
      const seen = new Set<string>();
      for (const { label, matcher } of matchers) {
        for (const match of await find(matcher)) {
          const key = `${match.page}:${match.rects.map((r) => `${r.x.toFixed(1)},${r.y.toFixed(1)}`).join(';')}`;
          if (seen.has(key)) continue;
          seen.add(key);
          found.push({ match, label, input: el('input', { type: 'checkbox' }) });
        }
      }
      found.sort((a, b) => a.match.page - b.match.page || a.match.rects[0]!.y - b.match.rects[0]!.y);
      results.textContent = '';
      if (!found.length) {
        results.append(el('p', { class: 'muted', text: t('findNoMatches') }));
      } else {
        results.append(el('p', { text: t('redactPatternsFound', found.length) }));
        const list = el('ul', { class: 'redact-summary pattern-list' });
        for (const f of found) {
          f.input.checked = true;
          list.append(el('li', {}, [el('label', { class: 'row' }, [f.input, el('span', { text: `${t('redactConfirmPage', f.match.page)} – ${f.label}: ` }), el('code', { text: f.match.text })])]));
        }
        results.append(list);
      }
      applyBtn.disabled = !found.length;
    } finally {
      scanBtn.disabled = false;
    }
  });
  applyBtn.addEventListener('click', () => h.close(found.filter((f) => f.input.checked).map((f) => f.match)));
  return (await h.result) ?? null;
}

/** Shows what a redaction will remove; resolves true when the user confirms the save. */
export async function confirmRedaction(summary: RedactionSummary, notices: readonly string[]): Promise<boolean> {
  const h = openDialog<boolean>(t('redactConfirmTitle'), { width: '520px' });
  h.body.append(el('p', { text: t('redactConfirmIntro') }));
  const list = el('ul', { class: 'redact-summary' });
  for (const p of summary.pages) {
    const parts: string[] = [];
    if (p.glyphs) parts.push(t('redactSumGlyphs', p.glyphs, p.textRuns));
    if (p.imagesRemoved) parts.push(t('redactSumImagesRemoved', p.imagesRemoved));
    if (p.imagesEdited) parts.push(t('redactSumImagesEdited', p.imagesEdited));
    if (p.pathsRemoved || p.pathsClipped) parts.push(t('redactSumPaths', p.pathsRemoved, p.pathsClipped));
    if (p.pathsKept) parts.push(t('redactSumPathsKept', p.pathsKept));
    if (p.annotations || p.fields) parts.push(t('redactSumAnnots', p.annotations, p.fields));
    list.append(el('li', {}, [el('b', { text: t('redactConfirmPage', p.page) }), el('span', { text: `: ${parts.length ? parts.join(', ') : t('redactSumNothing')}` })]));
  }
  if (summary.hiddenInfo) {
    const hi = summary.hiddenInfo;
    const parts: string[] = [];
    if (hi.metadata) parts.push(t('redactSumHiddenMeta'));
    if (hi.bookmarks) parts.push(t('redactSumHiddenBookmarks'));
    if (hi.attachments) parts.push(t('redactSumHiddenAttachments', hi.attachments));
    if (hi.scripts) parts.push(t('redactSumHiddenScripts', hi.scripts));
    list.append(el('li', {}, [el('span', { text: t('redactSumHidden', parts.length ? parts.join(', ') : t('redactSumHiddenNone')) })]));
  }
  h.body.append(list);
  if (notices.length) {
    h.body.append(el('p', { class: 'muted', text: t('redactConfirmNotices') }));
    h.body.append(el('ul', { class: 'redact-summary notices' }, notices.map((n) => el('li', { text: n }))));
  }
  if (summary.pages.length) h.body.append(el('p', { class: 'muted', text: t('redactConfirmVerified') }));
  h.footer.append(
    el('button', { text: t('cancel'), onclick: () => h.close(false) }),
    el('button', { class: 'primary', text: t('redactConfirmSave'), onclick: () => h.close(true) }),
  );
  return (await h.result) ?? false;
}
