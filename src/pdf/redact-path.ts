/**
 * Geometric clipping of vector paths for redaction: everything a path paints
 * inside a box is cut away from the path's own geometry, so nothing of it
 * remains in the file. Curves are flattened; the result is re-emitted as
 * polylines in the path's own user space.
 */
import polygonClipping, { type MultiPolygon, type Ring } from 'polygon-clipping';
import type { Box } from './redact';

export type Matrix = [number, number, number, number, number, number];
export type Pt = [number, number];

export interface Subpath {
  /** Device-space points (already through the CTM). */
  points: Pt[];
  closed: boolean;
}

/** Collects path construction operators into flattened device-space subpaths. */
export class PathBuilder {
  readonly subpaths: Subpath[] = [];
  private current: Subpath | null = null;
  private start: Pt = [0, 0];
  private last: Pt = [0, 0];

  constructor(private readonly ctm: Matrix) {}

  private dev(x: number, y: number): Pt {
    const m = this.ctm;
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  }

  moveTo(x: number, y: number): void {
    this.start = this.last = this.dev(x, y);
    this.current = { points: [this.last], closed: false };
    this.subpaths.push(this.current);
  }

  lineTo(x: number, y: number): void {
    if (!this.current) return this.moveTo(x, y);
    this.last = this.dev(x, y);
    this.current.points.push(this.last);
  }

  curveTo(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): void {
    if (!this.current) this.moveTo(x1, y1);
    const p0 = this.last, p1 = this.dev(x1, y1), p2 = this.dev(x2, y2), p3 = this.dev(x3, y3);
    flattenCubic(p0, p1, p2, p3, this.current!.points);
    this.last = p3;
  }

  /** `v`: first control point is the current point. */
  curveToV(x2: number, y2: number, x3: number, y3: number): void {
    if (!this.current) this.moveTo(x2, y2);
    const p0 = this.last, p2 = this.dev(x2, y2), p3 = this.dev(x3, y3);
    flattenCubic(p0, p0, p2, p3, this.current!.points);
    this.last = p3;
  }

  /** `y`: second control point is the end point. */
  curveToY(x1: number, y1: number, x3: number, y3: number): void {
    if (!this.current) this.moveTo(x1, y1);
    const p0 = this.last, p1 = this.dev(x1, y1), p3 = this.dev(x3, y3);
    flattenCubic(p0, p1, p3, p3, this.current!.points);
    this.last = p3;
  }

  rect(x: number, y: number, w: number, h: number): void {
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this.close();
  }

  close(): void {
    if (this.current) {
      this.current.closed = true;
      this.last = this.start;
      this.current = null; // a following segment starts a new subpath at `start`
      const s = this.start;
      this.pendingStart = s;
    }
  }

  private pendingStart: Pt | null = null;

  /** Called before line/curve after a close: PDF continues from the subpath start. */
  ensureOpen(): void {
    if (!this.current && this.pendingStart) {
      this.current = { points: [this.pendingStart], closed: false };
      this.subpaths.push(this.current);
      this.last = this.pendingStart;
      this.pendingStart = null;
    }
  }
}

/** Flattens a cubic Bézier into `out` (excluding p0, including p3). */
function flattenCubic(p0: Pt, p1: Pt, p2: Pt, p3: Pt, out: Pt[]): void {
  // Segment count from control-polygon length (device space is roughly points): ~0.1pt chord error.
  const len = dist(p0, p1) + dist(p1, p2) + dist(p2, p3);
  const n = Math.max(1, Math.min(96, Math.ceil(Math.sqrt(len * 4))));
  for (let i = 1; i <= n; i++) {
    const t = i / n, u = 1 - t;
    const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    out.push([a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]]);
  }
}

function dist(a: Pt, b: Pt): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function boxRing(b: Box): Ring {
  return [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1], [b.x0, b.y0]];
}

function ringArea(r: Ring): number {
  let s = 0;
  for (let i = 0; i + 1 < r.length; i++) s += r[i]![0] * r[i + 1]![1] - r[i + 1]![0] * r[i]![1];
  return s / 2;
}

function regionArea(region: MultiPolygon): number {
  let s = 0;
  for (const poly of region) for (let i = 0; i < poly.length; i++) s += Math.abs(ringArea(poly[i]!)) * (i === 0 ? 1 : -1);
  return s;
}

/**
 * Filled region of the subpaths with the boxes cut out, as polygons (outer ring + holes), or
 * null when the fill rule cannot be reproduced exactly (the caller then keeps the path whole).
 *
 * Even-odd is a plain xor of the contours. Nonzero is exact in the two cases that cover
 * practically all real paths: contours all wound the same way (table grids, overlapping
 * rectangles) fill their union; contours of mixed winding that never overlap a same-wound
 * one (outlined text, holes) fill their xor.
 */
export function subtractFromFill(subpaths: Subpath[], boxes: Box[], evenOdd = true): MultiPolygon | null {
  const rings: Ring[] = [];
  for (const sp of subpaths) {
    if (sp.points.length < 3) continue;
    const ring = sp.points.slice() as Ring;
    const first = ring[0]!, last = ring[ring.length - 1]!;
    if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
    if (ringArea(ring) !== 0) rings.push(ring);
  }
  if (!rings.length) return [];
  let region: MultiPolygon;
  try {
    const polys = rings.map((r) => [r] as [Ring]);
    if (evenOdd) region = polygonClipping.xor(...(polys as [[Ring]]));
    else {
      const pos = polys.filter((p) => ringArea(p[0]) > 0), neg = polys.filter((p) => ringArea(p[0]) < 0);
      if (!pos.length || !neg.length) region = polygonClipping.union(...(polys as [[Ring]]));
      else {
        // Mixed winding: xor is nonzero-exact only if no two same-wound contours overlap.
        const disjoint = (group: [Ring][]) => {
          const sum = group.reduce((s, p) => s + Math.abs(ringArea(p[0])), 0);
          return Math.abs(regionArea(polygonClipping.union(...(group as [[Ring]]))) - sum) <= sum * 1e-6 + 1e-6;
        };
        if (!disjoint(pos) || !disjoint(neg)) return null;
        region = polygonClipping.xor(...(polys as [[Ring]]));
      }
    }
    const [b0, ...bs] = boxes.map((b) => [boxRing(b)] as [Ring]);
    if (b0) region = polygonClipping.difference(region, b0, ...bs);
  } catch {
    return null;
  }
  return region;
}

/** Pieces of the stroked polylines that lie outside every box (boxes grown by `grow`). */
export function subtractFromStroke(subpaths: Subpath[], boxes: Box[], grow: number): Pt[][] {
  const grown = boxes.map((b) => ({ x0: b.x0 - grow, y0: b.y0 - grow, x1: b.x1 + grow, y1: b.y1 + grow }));
  const out: Pt[][] = [];
  for (const sp of subpaths) {
    const pts = sp.closed && sp.points.length > 1 ? [...sp.points, sp.points[0]!] : sp.points;
    let run: Pt[] = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const pieces = segmentOutside(pts[i]!, pts[i + 1]!, grown);
      for (const [a, b] of pieces) {
        const last = run[run.length - 1];
        if (!last || dist(last, a) > 1e-6) {
          if (run.length > 1) out.push(run);
          run = [a, b];
        } else run.push(b);
      }
    }
    if (run.length > 1) out.push(run);
  }
  return out;
}

/** Parts of segment a→b not inside any box, as sub-segments in order. */
function segmentOutside(a: Pt, b: Pt, boxes: Box[]): Array<[Pt, Pt]> {
  // Collect parameter intervals that are inside boxes, then return the complement.
  const inside: Array<[number, number]> = [];
  for (const box of boxes) {
    const t = clipParams(a, b, box);
    if (t) inside.push(t);
  }
  inside.sort((p, q) => p[0] - q[0]);
  const out: Array<[Pt, Pt]> = [];
  let cursor = 0;
  for (const [t0, t1] of inside) {
    if (t0 > cursor + 1e-9) out.push([lerp(a, b, cursor), lerp(a, b, t0)]);
    cursor = Math.max(cursor, t1);
  }
  if (cursor < 1 - 1e-9) out.push([lerp(a, b, cursor), lerp(a, b, 1)]);
  return out.filter(([p, q]) => dist(p, q) > 1e-6);
}

function lerp(a: Pt, b: Pt, t: number): Pt {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** Liang–Barsky: parameter range of a→b inside the box, or null. */
function clipParams(a: Pt, b: Pt, box: Box): [number, number] | null {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  let t0 = 0, t1 = 1;
  const checks: Array<[number, number]> = [
    [-dx, a[0] - box.x0],
    [dx, box.x1 - a[0]],
    [-dy, a[1] - box.y0],
    [dy, box.y1 - a[1]],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }
  return t1 > t0 ? [t0, t1] : null;
}

export function invert(m: Matrix): Matrix | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return null;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

function fmt(n: number): string {
  const s = n.toFixed(3).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}

/** Path construction operators (user space) for polygons; closes every ring. */
export function emitPolygons(polys: MultiPolygon, inv: Matrix): string {
  const parts: string[] = [];
  for (const poly of polys) for (const ring of poly) parts.push(emitRing(ring, inv, true));
  return parts.join('');
}

/** Path construction operators for open polylines. */
export function emitPolylines(lines: Pt[][], inv: Matrix): string {
  return lines.map((l) => emitRing(l, inv, false)).join('');
}

function emitRing(points: Pt[], inv: Matrix, close: boolean): string {
  const n = close && points.length > 1 && points[0]![0] === points[points.length - 1]![0] && points[0]![1] === points[points.length - 1]![1] ? points.length - 1 : points.length;
  let s = '';
  for (let i = 0; i < n; i++) {
    const [dx, dy] = points[i]!;
    const x = inv[0] * dx + inv[2] * dy + inv[4];
    const y = inv[1] * dx + inv[3] * dy + inv[5];
    s += `${fmt(x)} ${fmt(y)} ${i === 0 ? 'm' : 'l'}\n`;
  }
  return close ? s + 'h\n' : s;
}
