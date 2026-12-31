import { describe, expect, it } from 'vitest';
import { remapOverlays } from '../src/viewer/editing';
import type { Overlay } from '../src/shared/types';

const boxes = new Map([
  [1, { width: 612, height: 792, rotation: 0 }],
  [2, { width: 612, height: 792, rotation: 0 }],
  [3, { width: 612, height: 792, rotation: 0 }],
]);

const ov = (page: number, extra: Partial<Overlay> = {}): Overlay => ({ id: `o${page}`, page, kind: 'rect', x: 100, y: 200, w: 50, h: 20, ...extra });

describe('remapOverlays', () => {
  it('follows pages when they are reordered and drops overlays of deleted pages', () => {
    const out = remapOverlays([ov(1), ov(2), ov(3)], [{ source: 3 }, { source: 1 }], boxes);
    expect(out.map((o) => [o.id, o.page])).toEqual([['o3', 1], ['o1', 2]]);
  });

  it('rotates rect geometry 90° clockwise with the page', () => {
    const [r] = remapOverlays([ov(1)], [{ source: 1, rotate: 90 }], boxes);
    // (x, y, w, h) = (100, 200, 50, 20) on a 612x792 page → x' = 792 - 200 - 20 = 572, y' = 100, size swaps.
    expect(r).toMatchObject({ x: 572, y: 100, w: 20, h: 50 });
  });

  it('rotates four times back to the original', () => {
    const [r] = remapOverlays([ov(1, { kind: 'ink', points: [{ x: 0, y: 0 }, { x: 50, y: 20 }] })], [{ source: 1, rotate: 360 }], boxes);
    expect(r).toMatchObject({ x: 100, y: 200, w: 50, h: 20 });
    expect(r!.points).toEqual([{ x: 0, y: 0 }, { x: 50, y: 20 }]);
  });

  it('rotates counter-clockwise (−90°) and undoes a clockwise turn', () => {
    const [r] = remapOverlays([ov(1)], [{ source: 1, rotate: -90 }], boxes);
    // Counter-clockwise: (x, y, w, h) = (100, 200, 50, 20) → x' = y = 200, y' = W − x − w = 612 − 150 = 462.
    expect(r).toMatchObject({ x: 200, y: 462, w: 20, h: 50 });
    const [back] = remapOverlays([r!], [{ source: 1, rotate: 90 }], new Map([[1, { width: 612, height: 792, rotation: 270 }]]));
    expect(back).toMatchObject({ x: 100, y: 200, w: 50, h: 20 });
  });

  it('spins text/images around their centre instead of resizing them', () => {
    const [r] = remapOverlays([ov(1, { kind: 'text', text: 'hi' })], [{ source: 1, rotate: 90 }], boxes);
    expect(r).toMatchObject({ w: 50, h: 20, rotation: 90 });
    // Centre (125, 210) → (792 - 210, 125) = (582, 125)
    expect(r!.x + r!.w / 2).toBeCloseTo(582);
    expect(r!.y + r!.h / 2).toBeCloseTo(125);
  });

  it('shifts overlays when the page is cropped', () => {
    const [r] = remapOverlays([ov(1, { quads: [{ x: 100, y: 200, w: 50, h: 20 }] })], [{ source: 1, crop: { x: 40, y: 60, w: 400, h: 500 } }], boxes);
    expect(r).toMatchObject({ x: 60, y: 140 });
    expect(r!.quads).toEqual([{ x: 60, y: 140, w: 50, h: 20 }]);
  });
});
