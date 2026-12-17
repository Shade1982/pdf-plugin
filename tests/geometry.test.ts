import { describe, expect, it } from 'vitest';
import { clampRectToPage, displayedRectToPdf, displayedSize, pdfRectToDisplayed } from '../src/pdf/geometry';

const box = { width: 612, height: 792, rotation: 0 };

/** Rotates a point (px,py) around (ax,ay) by deg counter-clockwise (pdf-lib semantics). */
function rot(ax: number, ay: number, px: number, py: number, deg: number) {
  const r = (deg * Math.PI) / 180;
  return { x: ax + px * Math.cos(r) - py * Math.sin(r), y: ay + px * Math.sin(r) + py * Math.cos(r) };
}

/** Maps a raw PDF user-space point to displayed coordinates as pdf.js does for the given rotation. */
function pdfPointToDisplayed(px: number, py: number, b: { width: number; height: number; rotation: number }) {
  switch (b.rotation) {
    case 0:
      return { x: px, y: b.height - py };
    case 90:
      return { x: py, y: px };
    case 180:
      return { x: b.width - px, y: py };
    case 270:
      return { x: b.height - py, y: b.width - px };
    default:
      throw new Error('bad rotation');
  }
}

describe('displayedRectToPdf', () => {
  it('flips the y axis for unrotated pages', () => {
    const p = displayedRectToPdf({ x: 10, y: 20, w: 100, h: 50 }, box);
    expect(p).toEqual({ x: 10, y: 792 - 20 - 50, width: 100, height: 50, rotate: 0 });
  });

  it.each([0, 90, 180, 270])('keeps the image upright on a page rotated %i°', (rotation) => {
    const b = { ...box, rotation };
    const rect = { x: 30, y: 40, w: 120, h: 60 };
    const p = displayedRectToPdf(rect, b);
    // Image corners in user space after pdf-lib's rotation around the anchor.
    const bl = { x: p.x, y: p.y };
    const br = rot(p.x, p.y, p.width, 0, p.rotate);
    const tl = rot(p.x, p.y, 0, p.height, p.rotate);
    // Those corners must land where the viewer shows them.
    const dBl = pdfPointToDisplayed(bl.x, bl.y, b);
    const dBr = pdfPointToDisplayed(br.x, br.y, b);
    const dTl = pdfPointToDisplayed(tl.x, tl.y, b);
    expect(dBl.x).toBeCloseTo(rect.x);
    expect(dBl.y).toBeCloseTo(rect.y + rect.h);
    expect(dBr.x).toBeCloseTo(rect.x + rect.w);
    expect(dBr.y).toBeCloseTo(rect.y + rect.h);
    expect(dTl.x).toBeCloseTo(rect.x);
    expect(dTl.y).toBeCloseTo(rect.y);
  });
});

describe('pdfRectToDisplayed', () => {
  it.each([0, 90, 180, 270])('round-trips axis-aligned rects at %i°', (rotation) => {
    const b = { ...box, rotation };
    const rect = { x: 30, y: 40, w: 120, h: 60 };
    const p = displayedRectToPdf(rect, b);
    // Normalise the pdf-lib placement to an axis-aligned rect in user space.
    const corners = [
      { x: p.x, y: p.y },
      rot(p.x, p.y, p.width, 0, p.rotate),
      rot(p.x, p.y, 0, p.height, p.rotate),
      rot(p.x, p.y, p.width, p.height, p.rotate),
    ];
    const minX = Math.min(...corners.map((c) => c.x));
    const minY = Math.min(...corners.map((c) => c.y));
    const maxX = Math.max(...corners.map((c) => c.x));
    const maxY = Math.max(...corners.map((c) => c.y));
    const back = pdfRectToDisplayed({ x: minX, y: minY, w: maxX - minX, h: maxY - minY }, b);
    expect(back.x).toBeCloseTo(rect.x);
    expect(back.y).toBeCloseTo(rect.y);
    expect(back.w).toBeCloseTo(rect.w);
    expect(back.h).toBeCloseTo(rect.h);
  });
});

describe('displayedSize / clampRectToPage', () => {
  it('swaps dimensions for 90/270', () => {
    expect(displayedSize({ ...box, rotation: 90 })).toEqual({ width: 792, height: 612 });
    expect(displayedSize({ ...box, rotation: 450 })).toEqual({ width: 792, height: 612 });
  });
  it('keeps rects within the page', () => {
    expect(clampRectToPage({ x: 600, y: -10, w: 100, h: 50 }, box)).toEqual({ x: 512, y: 0, w: 100, h: 50 });
    expect(clampRectToPage({ x: 0, y: 0, w: 1000, h: 50 }, box).w).toBe(612);
  });
});
