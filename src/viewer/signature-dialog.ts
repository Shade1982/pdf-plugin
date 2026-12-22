import {
  MAX_PLACE_WIDTH,
  MIN_PLACE_WIDTH,
  SIGNATURE_FONTS,
  canvasToSignature,
  defaultPlaceWidth,
  ensureSignatureFonts,
  imageFileToSignature,
  mmToPt,
  placeSize,
  ptToMm,
  renderTypedSignature,
  trimCanvas,
  type SignatureImage,
} from '../shared/signature';
import { currentLocale, t } from '../shared/i18n';
import { addSignature, getSignatures, removeSignature, uid, updateSignature } from '../shared/storage';
import type { SavedSignature, SignatureKind } from '../shared/types';
import { el, openDialog, toast } from './ui';

export interface SignatureChoice {
  image: SignatureImage;
  /** Id of the saved signature this came from (or was just saved as), if any. */
  savedId?: string;
  /** Preferred width on the page in points; undefined = default. */
  placeWidth?: number;
}

const INK_COLORS = ['#101828', '#1a3fa8', '#0b6b3a', '#8b1d1d'];

/**
 * Signature dialog: pick a saved signature or create one by drawing, typing or
 * uploading. Resolves with the chosen image (already saved if requested).
 */
export async function openSignatureDialog(kind: SignatureKind = 'signature'): Promise<SignatureChoice | undefined> {
  const h = openDialog<SignatureChoice>(kind === 'initials' ? t('sigAddInitials') : t('sigAddSignature'), { width: '620px' });
  const [saved] = await Promise.all([getSignatures().then((all) => all.filter((s) => s.kind === kind)), ensureSignatureFonts()]);

  const tabs = el('div', { class: 'tabs' });
  const panes = el('div');
  const tabDefs: Array<{ id: string; label: string; build: () => HTMLElement }> = [];
  if (saved.length) tabDefs.push({ id: 'saved', label: t('sigTabSaved', saved.length), build: () => buildSaved() });
  tabDefs.push(
    { id: 'draw', label: t('sigTabDraw'), build: () => buildDraw() },
    { id: 'type', label: t('sigTabType'), build: () => buildType() },
    { id: 'upload', label: t('sigTabImage'), build: () => buildUpload() },
  );

  let currentImage: SignatureImage | null = null;
  let currentSaved: SavedSignature | null = null;
  let activeId = tabDefs[0]!.id;
  const saveCheck = el('input', { type: 'checkbox', checked: true });
  const nameInput = el('input', { type: 'text', placeholder: kind === 'initials' ? t('sigInitialsNamePlaceholder') : t('sigNamePlaceholder'), style: 'width:180px' });
  const apply = el('button', { class: 'primary', text: t('apply') });
  apply.disabled = true;

  function setImage(img: SignatureImage | null) {
    currentImage = img;
    apply.disabled = !img;
  }

  function show(id: string) {
    activeId = id;
    setImage(null);
    panes.innerHTML = '';
    tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset['id'] === id));
    panes.append(tabDefs.find((t) => t.id === id)!.build());
    saveRow.classList.toggle('hidden', id === 'saved');
  }

  for (const t of tabDefs) {
    tabs.append(el('button', { 'data-id': t.id, text: t.label, onclick: () => show(t.id) }));
  }

  const saveRow = el('div', { class: 'row', style: 'margin-top:12px' }, [
    el('label', { class: 'row' }, [saveCheck, t('sigSaveForLater')]),
    nameInput,
  ]);

  h.body.append(tabs, panes, saveRow);
  h.footer.append(el('button', { text: t('cancel'), onclick: () => h.close() }), apply);

  apply.addEventListener('click', async () => {
    if (!currentImage) return;
    if (activeId === 'saved' && currentSaved) {
      h.close({ image: currentImage, savedId: currentSaved.id, placeWidth: currentSaved.placeWidth });
      return;
    }
    let savedId: string | undefined;
    if (activeId !== 'saved' && saveCheck.checked) {
      const sig: SavedSignature = {
        id: uid(),
        kind,
        name: nameInput.value.trim() || t(kind === 'initials' ? 'sigDefaultInitialsName' : 'sigDefaultName', new Date().toLocaleDateString(currentLocale())),
        dataUrl: currentImage.dataUrl,
        width: currentImage.width,
        height: currentImage.height,
        createdAt: Date.now(),
      };
      await addSignature(sig);
      savedId = sig.id;
      toast(t('sigSaved'));
    }
    h.close({ image: currentImage, savedId });
  });

  // ---------- Saved ----------
  function buildSaved(): HTMLElement {
    currentSaved = null;
    const grid = el('div', { class: 'saved-grid' });
    // Size on page: slider in mm, preview at 100 % zoom, persisted per signature.
    const slider = el('input', { type: 'range', min: Math.round(ptToMm(MIN_PLACE_WIDTH)), max: Math.round(ptToMm(MAX_PLACE_WIDTH)), step: 1 });
    const out = el('output');
    const reset = el('button', { text: t('sigSizeReset') });
    const previewImg = el('img', { alt: '' });
    const preview = el('div', { class: 'sig-size-preview' }, [previewImg]);
    const sizeRow = el('div', { class: 'sig-size hidden' }, [
      el('div', { class: 'row' }, [el('span', { text: t('sigSizeOnPage') }), slider, out, reset]),
      el('p', { class: 'muted', text: t('sigSizePreview') }),
      preview,
    ]);
    const renderSize = () => {
      if (!currentSaved) return;
      const { width } = placeSize(currentSaved);
      const mm = Math.round(ptToMm(width));
      slider.value = String(mm);
      out.textContent = t('sigWidthMm', mm);
      reset.disabled = currentSaved.placeWidth === undefined;
      previewImg.src = currentSaved.dataUrl;
      previewImg.style.width = `${(width * 96) / 72}px`;
    };
    const persist = async (placeWidth: number | undefined) => {
      if (!currentSaved) return;
      currentSaved.placeWidth = placeWidth;
      await updateSignature(currentSaved.id, { placeWidth });
      renderSize();
    };
    slider.addEventListener('input', () => {
      if (!currentSaved) return;
      const width = mmToPt(Number(slider.value));
      out.textContent = t('sigWidthMm', Number(slider.value));
      previewImg.style.width = `${(width * 96) / 72}px`;
    });
    slider.addEventListener('change', () => {
      const width = Math.round(mmToPt(Number(slider.value)));
      // Snapping back onto the default keeps the signature on "default size".
      void persist(currentSaved && Math.abs(width - defaultPlaceWidth(currentSaved)) < 1 ? undefined : width);
    });
    reset.addEventListener('click', () => void persist(undefined));

    for (const s of saved) {
      const item = el('div', { class: 'saved-item', title: s.name }, [
        el('img', { src: s.dataUrl, alt: s.name }),
        el('div', { class: 'name', text: s.name }),
      ]);
      const rm = el('button', { class: 'remove danger', text: '✕', title: t('delete') });
      rm.addEventListener('click', async (e) => {
        e.stopPropagation();
        await removeSignature(s.id);
        item.remove();
        if (currentSaved === s) {
          currentSaved = null;
          setImage(null);
          sizeRow.classList.add('hidden');
        }
      });
      item.append(rm);
      item.addEventListener('click', () => {
        grid.querySelectorAll<HTMLElement>('.saved-item').forEach((n) => {
          n.classList.remove('selected');
          n.style.borderColor = '';
        });
        item.classList.add('selected');
        item.style.borderColor = 'var(--primary)';
        currentSaved = s;
        setImage({ dataUrl: s.dataUrl, width: s.width, height: s.height });
        sizeRow.classList.remove('hidden');
        renderSize();
      });
      item.addEventListener('dblclick', () => h.close({ image: { dataUrl: s.dataUrl, width: s.width, height: s.height }, savedId: s.id, placeWidth: s.placeWidth }));
      grid.append(item);
    }
    return el('div', {}, [el('p', { class: 'muted', text: t('sigSavedHint') }), grid, sizeRow]);
  }

  // ---------- Draw ----------
  function buildDraw(): HTMLElement {
    const canvas = el('canvas');
    const wrap = el('div', { class: 'sig-canvas-wrap' }, [canvas]);
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    let color = INK_COLORS[0]!;
    let drawing = false;
    let hasInk = false;
    let last: { x: number; y: number } | null = null;
    const ctx = canvas.getContext('2d')!;

    const size = () => {
      const w = wrap.clientWidth || 560;
      const h = 180;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
    };
    requestAnimationFrame(size);

    const pos = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    canvas.addEventListener('pointerdown', (e) => {
      drawing = true;
      last = pos(e);
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drawing || !last) return;
      const p = pos(e);
      const pressure = e.pressure && e.pressure !== 0.5 ? e.pressure : 0.6;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5 + pressure * 2.5;
      ctx.beginPath();
      ctx.moveTo(last.x, last.y);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      last = p;
      hasInk = true;
      commit();
    });
    const stop = () => {
      drawing = false;
      last = null;
    };
    canvas.addEventListener('pointerup', stop);
    canvas.addEventListener('pointercancel', stop);

    let commitTimer: number | undefined;
    const commit = () => {
      window.clearTimeout(commitTimer);
      commitTimer = window.setTimeout(() => {
        if (!hasInk) return setImage(null);
        const trimmed = trimCanvas(canvas, 6 * dpr);
        // Scale so a full-width drawing lands at ~220pt on the page.
        const scale = Math.max(dpr, trimmed.width / 220);
        setImage(canvasToSignature(trimmed, scale));
      }, 150);
    };

    const colors = el('div', { class: 'color-row' });
    for (const c of INK_COLORS) {
      const b = el('button', { style: `background:${c}`, class: c === color ? 'active' : '', title: c });
      b.addEventListener('click', () => {
        color = c;
        colors.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      });
      colors.append(b);
    }
    const clear = el('button', { text: t('sigClear') });
    clear.addEventListener('click', () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      hasInk = false;
      setImage(null);
    });
    return el('div', {}, [
      el('p', { class: 'muted', text: t('sigDrawHint') }),
      wrap,
      el('div', { class: 'row', style: 'margin-top:8px; justify-content: space-between' }, [colors, clear]),
    ]);
  }

  // ---------- Type ----------
  function buildType(): HTMLElement {
    const input = el('input', { type: 'text', placeholder: kind === 'initials' ? t('sigYourInitials') : t('sigYourName'), style: 'width:100%' });
    const preview = el('div', { class: 'sig-preview' }, [el('span', { class: 'muted', text: t('preview') })]);
    let font = SIGNATURE_FONTS[0]!;
    let color = INK_COLORS[0]!;
    const fontRow = el('div', { class: 'row', style: 'flex-wrap:wrap' });
    for (const f of SIGNATURE_FONTS) {
      const b = el('button', { text: t(f.labelKey), style: `font-family:${f.css}; font-size:18px`, class: f === font ? 'active primary' : '' });
      b.addEventListener('click', () => {
        font = f;
        fontRow.querySelectorAll('button').forEach((x) => x.classList.toggle('primary', x === b));
        render();
      });
      fontRow.append(b);
    }
    const colors = el('div', { class: 'color-row' });
    for (const c of INK_COLORS) {
      const b = el('button', { style: `background:${c}`, class: c === color ? 'active' : '' });
      b.addEventListener('click', () => {
        color = c;
        colors.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
        render();
      });
      colors.append(b);
    }
    const render = () => {
      const text = input.value.trim();
      preview.innerHTML = '';
      if (!text) {
        preview.append(el('span', { class: 'muted', text: t('preview') }));
        return setImage(null);
      }
      const img = renderTypedSignature(text, font.css, color);
      preview.append(el('img', { src: img.dataUrl, alt: text }));
      setImage(img);
      if (!nameInput.value) nameInput.placeholder = text;
    };
    input.addEventListener('input', render);
    setTimeout(() => input.focus(), 0);
    return el('div', {}, [
      el('div', { class: 'field' }, [input]),
      el('div', { class: 'field' }, [el('label', { text: t('style') }), fontRow]),
      el('div', { class: 'field' }, [el('label', { text: t('colour') }), colors]),
      preview,
    ]);
  }

  // ---------- Upload ----------
  function buildUpload(): HTMLElement {
    const file = el('input', { type: 'file', accept: 'image/*' });
    const removeWhite = el('input', { type: 'checkbox', checked: true });
    const preview = el('div', { class: 'sig-preview' }, [el('span', { class: 'muted', text: t('sigChooseImage') })]);
    let lastFile: File | null = null;
    const render = async () => {
      if (!lastFile) return;
      const img = await imageFileToSignature(lastFile, removeWhite.checked);
      preview.innerHTML = '';
      preview.append(el('img', { src: img.dataUrl, alt: '' }));
      setImage(img);
    };
    file.addEventListener('change', () => {
      lastFile = file.files?.[0] ?? null;
      void render();
    });
    removeWhite.addEventListener('change', () => void render());
    return el('div', {}, [
      el('div', { class: 'field' }, [file]),
      el('label', { class: 'row', style: 'margin-bottom:10px' }, [removeWhite, t('sigRemoveWhite')]),
      preview,
    ]);
  }

  show(activeId);
  return h.result;
}
