/**
 * Coordinate conversion between the *displayed* page frame (top-left origin,
 * page /Rotate applied, units = PDF points) and the raw PDF user space
 * (bottom-left origin, unrotated).
 */

export interface PageBox {
  /** Unrotated page width in points. */
  width: number;
  /** Unrotated page height in points. */
  height: number;
  /** Effective page rotation, 0 | 90 | 180 | 270. */
  rotation: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfPlacement {
  /** Bottom-left of the (rotated) image in PDF user space. */
  x: number;
  y: number;
  /** Image drawing size *before* rotation. */
  width: number;
  height: number;
  /** Degrees to rotate the image (counter-clockwise, pdf-lib convention). */
  rotate: number;
}

export function normalizeRotation(r: number): number {
  return ((Math.round(r / 90) * 90) % 360 + 360) % 360;
}

/** Displayed size of a page given its rotation. */
export function displayedSize(box: PageBox): { width: number; height: number } {
  const rot = normalizeRotation(box.rotation);
  return rot === 90 || rot === 270
    ? { width: box.height, height: box.width }
    : { width: box.width, height: box.height };
}

/**
 * Maps a rectangle in displayed coordinates to a pdf-lib drawImage placement
 * so that the drawn image appears upright to a reader viewing the rotated page.
 */
export function displayedRectToPdf(rect: Rect, box: PageBox): PdfPlacement {
  const rot = normalizeRotation(box.rotation);
  const { width: W, height: H } = box; // unrotated page size
  const { x, y, w, h } = rect;

  switch (rot) {
    case 0:
      return { x, y: H - y - h, width: w, height: h, rotate: 0 };
    // pdf.js viewport for /Rotate 90 maps display (dx, dy) -> pdf (py, px);
    // pdf-lib rotates images counter-clockwise around their bottom-left anchor.
    case 90:
      return { x: y + h, y: x, width: w, height: h, rotate: 90 };
    case 180:
      return { x: W - x, y: y + h, width: w, height: h, rotate: 180 };
    case 270:
      return { x: W - y - h, y: H - x, width: w, height: h, rotate: 270 };
    default:
      return { x, y: H - y - h, width: w, height: h, rotate: 0 };
  }
}

/**
 * Inverse of displayedRectToPdf for axis-aligned rects given in raw PDF user
 * space (bottom-left origin). Used to position existing annotations.
 */
export function pdfRectToDisplayed(r: { x: number; y: number; w: number; h: number }, box: PageBox): Rect {
  const rot = normalizeRotation(box.rotation);
  const { width: W, height: H } = box;
  switch (rot) {
    case 0:
      return { x: r.x, y: H - r.y - r.h, w: r.w, h: r.h };
    case 90:
      return { x: r.y, y: r.x, w: r.h, h: r.w };
    case 180:
      return { x: W - r.x - r.w, y: r.y, w: r.w, h: r.h };
    case 270:
      return { x: H - r.y - r.h, y: W - r.x - r.w, w: r.h, h: r.w };
    default:
      return { x: r.x, y: H - r.y - r.h, w: r.w, h: r.h };
  }
}

export function clampRectToPage(rect: Rect, box: PageBox): Rect {
  const { width, height } = displayedSize(box);
  const w = Math.min(rect.w, width);
  const h = Math.min(rect.h, height);
  return {
    x: Math.max(0, Math.min(rect.x, width - w)),
    y: Math.max(0, Math.min(rect.y, height - h)),
    w,
    h,
  };
}
