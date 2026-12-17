// Uploads a package to the Microsoft Edge Add-ons store and submits it for
// certification, using the Partner Center Update REST API (v1.1, API key auth).
// https://learn.microsoft.com/microsoft-edge/extensions/update/api/using-addons-api
//
// Usage: EDGE_CLIENT_ID=… EDGE_API_KEY=… EDGE_PRODUCT_ID=… node scripts/edge-publish.mjs <zip> [notes-file]
//        node scripts/edge-publish.mjs --check   (verifies credentials without changing anything)
import { readFileSync } from 'node:fs';

const [zipPath, notesPath] = process.argv.slice(2);
const { EDGE_CLIENT_ID, EDGE_API_KEY, EDGE_PRODUCT_ID } = process.env;
if (!zipPath) fail('Usage: node scripts/edge-publish.mjs <package.zip> [notes.md] | --check');
if (!EDGE_CLIENT_ID || !EDGE_API_KEY || !EDGE_PRODUCT_ID) fail('EDGE_CLIENT_ID, EDGE_API_KEY and EDGE_PRODUCT_ID must be set');

const API = 'https://api.addons.microsoftedge.microsoft.com';
const base = `${API}/v1/products/${EDGE_PRODUCT_ID}/submissions`;
const headers = { Authorization: `ApiKey ${EDGE_API_KEY}`, 'X-ClientID': EDGE_CLIENT_ID };

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

async function request(url, init) {
  const res = await fetch(url, { ...init, headers: { ...headers, ...(init?.headers ?? {}) } });
  if (!res.ok && res.status !== 202) {
    fail(`${init?.method ?? 'GET'} ${url} → ${res.status} ${res.statusText}\n${await res.text()}`);
  }
  return res;
}

/** Polls an operation URL until it leaves InProgress; returns the final status body. */
async function waitFor(operationUrl, label) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const res = await request(operationUrl);
    const body = await res.json().catch(() => ({}));
    const status = body.status ?? 'Unknown';
    console.log(`${label}: ${status}${body.message ? ` – ${body.message}` : ''}`);
    if (status === 'Succeeded') return body;
    if (status === 'Failed') fail(`${label} failed: ${JSON.stringify(body, null, 2)}`);
    await new Promise((r) => setTimeout(r, 10_000));
  }
  fail(`${label} timed out`);
}

if (zipPath === '--check') {
  // Status lookup of a non-existent operation: bad credentials → 401/403, valid → 404.
  const res = await fetch(`${base}/operations/00000000-0000-0000-0000-000000000000`, { headers });
  if (res.status === 401 || res.status === 403) fail(`Credentials rejected (${res.status}): ${await res.text()}`);
  if (res.status === 400) fail(`Request rejected (${res.status}) – check EDGE_CLIENT_ID / EDGE_PRODUCT_ID format: ${await res.text()}`);
  console.log(`Credentials accepted (API answered ${res.status} for a probe request). Product ${EDGE_PRODUCT_ID} is reachable.`);
  process.exit(0);
}

// 1. Upload the package into the draft submission.
console.log(`Uploading ${zipPath}…`);
const upload = await request(`${base}/draft/package`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/zip' },
  body: readFileSync(zipPath),
});
const uploadOp = upload.headers.get('location');
if (!uploadOp) fail('Upload response had no Location header');
await waitFor(`${base}/draft/package/operations/${uploadOp.split('/').pop()}`, 'Package upload');

// 2. Submit the draft for certification.
const notes = notesPath ? readFileSync(notesPath, 'utf8').slice(0, 2000) : 'Automated release via GitHub Actions.';
console.log('Submitting for certification…');
const publish = await request(base, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ notes }),
});
const publishOp = publish.headers.get('location');
if (!publishOp) fail('Publish response had no Location header');
await waitFor(`${base}/operations/${publishOp.split('/').pop()}`, 'Submission');
console.log('Submitted. Certification progress is shown in Partner Center; you will receive an email when it completes.');
