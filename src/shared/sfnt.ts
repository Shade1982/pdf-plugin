/**
 * Minimal reading of SFNT (TrueType/OpenType) containers: enough to check a
 * font's embedding permissions and to pull one face out of a collection file,
 * which is what the Local Font Access API hands us for fonts like Cambria.
 */

const TAG_TTCF = 0x74746366; // 'ttcf'

interface TableRecord {
  tag: string;
  offset: number;
  length: number;
}

function u32(v: DataView, o: number): number {
  return v.getUint32(o);
}

function tag(v: DataView, o: number): string {
  return String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
}

/** Offsets of the face headers in the file (one for a plain font, several for a collection). */
function faceOffsets(bytes: Uint8Array): number[] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12) return [];
  if (u32(v, 0) !== TAG_TTCF) return [0];
  const n = u32(v, 8);
  const out: number[] = [];
  for (let i = 0; i < n && 12 + i * 4 + 4 <= bytes.length; i++) out.push(u32(v, 12 + i * 4));
  return out;
}

function tables(bytes: Uint8Array, face: number): TableRecord[] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (face + 12 > bytes.length) return [];
  const n = v.getUint16(face + 4);
  const out: TableRecord[] = [];
  for (let i = 0; i < n; i++) {
    const o = face + 12 + i * 16;
    if (o + 16 > bytes.length) break;
    out.push({ tag: tag(v, o), offset: u32(v, o + 8), length: u32(v, o + 12) });
  }
  return out;
}

/** PostScript name (name ID 6) of a face, from its `name` table. */
export function postscriptName(bytes: Uint8Array, face = 0): string | null {
  const name = tables(bytes, face).find((t) => t.tag === 'name');
  if (!name || name.offset + 6 > bytes.length) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = v.getUint16(name.offset + 2);
  const strings = name.offset + v.getUint16(name.offset + 4);
  let fallback: string | null = null;
  for (let i = 0; i < count; i++) {
    const r = name.offset + 6 + i * 12;
    if (r + 12 > bytes.length) break;
    const platform = v.getUint16(r), nameId = v.getUint16(r + 6), length = v.getUint16(r + 8), offset = v.getUint16(r + 10);
    if (nameId !== 6) continue;
    const start = strings + offset;
    if (start + length > bytes.length) continue;
    if (platform === 3 || platform === 0) {
      let s = '';
      for (let k = 0; k + 1 < length; k += 2) s += String.fromCharCode(v.getUint16(start + k));
      return s;
    }
    if (platform === 1 && fallback === null) fallback = String.fromCharCode(...bytes.subarray(start, start + length));
  }
  return fallback;
}

export type EmbeddingPermission = 'installable' | 'editable' | 'preview-print' | 'restricted' | 'bitmap-only';

/**
 * Embedding permission from the OS/2 `fsType` field. Fonts marked restricted
 * must not be embedded in documents; bitmap-only ones are useless to us.
 */
export function embeddingPermission(bytes: Uint8Array, face = 0): { permission: EmbeddingPermission; subsetAllowed: boolean } | null {
  const os2 = tables(bytes, face).find((t) => t.tag === 'OS/2');
  if (!os2 || os2.offset + 10 > bytes.length) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fsType = v.getUint16(os2.offset + 8);
  const subsetAllowed = (fsType & 0x0100) === 0;
  if (fsType & 0x0200) return { permission: 'bitmap-only', subsetAllowed };
  if (fsType & 0x0002 && !(fsType & 0x000c)) return { permission: 'restricted', subsetAllowed };
  if (fsType & 0x0008) return { permission: 'editable', subsetAllowed };
  if (fsType & 0x0004) return { permission: 'preview-print', subsetAllowed };
  return { permission: 'installable', subsetAllowed };
}

/**
 * Returns a stand-alone font for the face with the given PostScript name
 * (or the first face when `name` is null); the input itself when it is not a collection.
 */
export function extractFace(bytes: Uint8Array, name: string | null): Uint8Array | null {
  const faces = faceOffsets(bytes);
  if (!faces.length) return null;
  if (faces.length === 1 && faces[0] === 0) return name && postscriptName(bytes) !== name ? null : bytes;
  const face = name ? faces.find((f) => postscriptName(bytes, f) === name) : faces[0];
  if (face === undefined) return null;
  const recs = tables(bytes, face);
  const headerSize = 12 + recs.length * 16;
  const total = headerSize + recs.reduce((n, t) => n + ((t.length + 3) & ~3), 0);
  const out = new Uint8Array(total);
  const ov = new DataView(out.buffer);
  out.set(bytes.subarray(face, face + 12)); // sfnt version, numTables, searchRange…
  let cursor = headerSize;
  recs.forEach((t, i) => {
    const o = 12 + i * 16;
    out.set(bytes.subarray(face + o, face + o + 8), o); // tag + checksum
    ov.setUint32(o + 8, cursor);
    ov.setUint32(o + 12, t.length);
    out.set(bytes.subarray(t.offset, t.offset + t.length), cursor);
    cursor += (t.length + 3) & ~3;
  });
  return out;
}
