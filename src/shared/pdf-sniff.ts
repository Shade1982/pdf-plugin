/**
 * pdf.js looks for the `%PDF-` signature within the first 1 KiB of a file (some
 * generators prepend junk); anything beyond that fails with "Invalid PDF
 * structure" anyway, so use the same window when deciding whether a fetched
 * response is a PDF at all.
 */
const HEADER_SEARCH_LIMIT = 1024;
const SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

export function hasPdfHeader(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, HEADER_SEARCH_LIMIT) - SIGNATURE.length;
  for (let i = 0; i <= end; i++) {
    let j = 0;
    while (j < SIGNATURE.length && bytes[i + j] === SIGNATURE[j]) j++;
    if (j === SIGNATURE.length) return true;
  }
  return false;
}
