/**
 * Reads the text of every cell in an .xlsx file, in the browser, with no
 * library: an .xlsx is a zip of XML files, and the platform can inflate
 * (DecompressionStream 'deflate-raw', also in Node 22 for the tests).
 *
 * Only what the participant-email editor needs: the strings in the cells
 * (shared strings, inline strings and plain values) of every worksheet.
 * Formatting, formulas and dates are ignored. The file never leaves the
 * browser: only the email addresses found in it are sent on.
 */

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

/** The files in a zip, by name, still compressed. */
function zipEntries(bytes) {
  // End of central directory: 22 bytes, signature 0x06054b50, near the end (a comment can follow).
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (u32(bytes, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('This is not an .xlsx file (no zip directory found).');
  const count = u16(bytes, eocd + 10);
  let p = u32(bytes, eocd + 16);
  const entries = new Map();
  const names = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (u32(bytes, p) !== 0x02014b50) throw new Error('The .xlsx file looks damaged.');
    const method = u16(bytes, p + 10);
    const size = u32(bytes, p + 20);
    const nameLen = u16(bytes, p + 28);
    const extraLen = u16(bytes, p + 30);
    const commentLen = u16(bytes, p + 32);
    const local = u32(bytes, p + 42);
    const name = names.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    const start = local + 30 + u16(bytes, local + 26) + u16(bytes, local + 28);
    entries.set(name, { method, data: bytes.subarray(start, start + size) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function inflate(entry) {
  if (entry.method === 0) return new TextDecoder().decode(entry.data);
  if (entry.method !== 8) throw new Error('The .xlsx file uses a compression this reader does not know.');
  const stream = new Blob([entry.data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Response(stream).text();
}

const unescapeXml = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** All <t> texts inside an XML fragment, joined (rich text splits a string into runs). */
const texts = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => unescapeXml(m[1])).join('');

/**
 * @param {ArrayBuffer | Uint8Array} buffer  the .xlsx file
 * @returns {Promise<string[]>} the text of every non-empty cell, sheet by sheet, row by row
 */
export async function xlsxCells(buffer) {
  const entries = zipEntries(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));
  const shared = entries.has('xl/sharedStrings.xml')
    ? [...(await inflate(entries.get('xl/sharedStrings.xml'))).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]))
    : [];
  const sheets = [...entries.keys()]
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
  if (!sheets.length) throw new Error('No worksheet found in the .xlsx file.');

  const cells = [];
  for (const name of sheets) {
    const xml = await inflate(entries.get(name));
    for (const m of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = m[1];
      const inner = m[2] ?? '';
      const type = attrs.match(/\bt="([^"]+)"/)?.[1];
      let value;
      if (type === 'inlineStr') value = texts(inner);
      else {
        const v = inner.match(/<v>([^<]*)<\/v>/)?.[1];
        if (v === undefined) continue;
        value = type === 's' ? shared[Number(v)] : unescapeXml(v);
      }
      if (value) cells.push(value);
    }
  }
  return cells;
}
