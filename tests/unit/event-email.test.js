import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHECKLIST,
  defaultSubject,
  eventEmail,
  extractEmails,
  googleCalendarLink,
  icsInput,
  validateEvent,
} from '../../src/lib/event-email.js';
import { buildIcs } from '../../src/lib/ics.js';
import { xlsxCells } from '../../src/lib/xlsx-cells.js';

const input = {
  slug: 'heilandt-tango',
  title: 'Heilandt × Tango Garden: Free Argentine Tango Class',
  date: '2027-01-17',
  start: '16:00',
  end: '17:30',
  place: 'Heilandt, Ehrenstraße 1',
  address: 'Heilandt Kaffeerösterei, Ehrenstraße 1, 50672 Köln',
  mapsUrl: 'https://maps.app.goo.gl/abc123',
  price: 'Free',
  whatsapp: 'https://chat.whatsapp.com/AbC123xyz',
  checklist: 'Arrive early.\n\nBring water.',
};

describe('validateEvent', () => {
  it('accepts a full event and splits the checklist into lines', () => {
    const r = validateEvent(input);
    expect(r.error).toBeUndefined();
    expect(r.event.checklist).toEqual(['Arrive early.', 'Bring water.']);
  });

  it.each([
    [{ slug: 'Bad Slug' }, 'link'],
    [{ title: '' }, 'title'],
    [{ date: '2027-02-30' }, 'date'],
    [{ start: '9:00' }, 'HH:MM'],
    [{ end: '15:00' }, 'after the start'],
    [{ place: '' }, 'location'],
    [{ mapsUrl: 'http://example.com' }, 'https'],
    [{ whatsapp: 'https://example.com/group' }, 'WhatsApp'],
  ])('rejects %o', (change, message) => {
    expect(validateEvent({ ...input, ...change }).error).toContain(message);
  });
});

describe('eventEmail', () => {
  const ev = validateEvent(input).event;
  const { subject, html, text } = eventEmail({ ...ev, banner: 'v1' });

  it('suggests a subject with the short date', () => {
    expect(subject).toBe("You're in: Heilandt × Tango Garden: Free Argentine Tango Class, Sun 17 Jan");
    expect(defaultSubject({})).toBe("You're in: your Tango Garden event");
  });

  it('uses hosted images, never cid: attachments', () => {
    expect(html).toContain('src="https://tangogarden.de/assets/email/tango-garden-logo.png"');
    expect(html).toContain('src="https://tangogarden.de/event/heilandt-tango/banner.jpg?v=v1"');
    expect(html).not.toContain('cid:');
  });

  it('links the hosted calendar file and a one-off Google Calendar event', () => {
    expect(html).toContain('href="https://tangogarden.de/event/heilandt-tango.ics"');
    const gcal = new URL(googleCalendarLink(ev));
    expect(gcal.searchParams.get('dates')).toBe('20270117T160000/20270117T173000');
    expect(gcal.searchParams.get('ctz')).toBe('Europe/Berlin');
    expect(gcal.searchParams.has('recur')).toBe(false);
  });

  it('keeps location phrases together but lets the comma wrap', () => {
    expect(html).toContain('Heilandt, Ehrenstraße&nbsp;1');
  });

  it('links the whole location and address to the directions link (not just the street Gmail spots)', () => {
    expect(html).toContain(
      '<a href="https://maps.app.goo.gl/abc123" target="_blank" style="color:#2d5016;text-decoration:underline">Heilandt, Ehrenstraße&nbsp;1</a>'
    );
    expect(html).toContain('>Heilandt Kaffeerösterei, Ehrenstraße 1, 50672 Köln</a></strong>');
    const plain = eventEmail({ ...ev, mapsUrl: '' }).html;
    expect(plain).not.toContain('maps.app.goo.gl');
    expect(plain).toContain('<strong>Heilandt Kaffeerösterei, Ehrenstraße 1, 50672 Köln</strong>');
  });

  it('escapes what the team types', () => {
    const out = eventEmail({ ...ev, title: 'Tango <b>& "you"</b>' }).html;
    expect(out).toContain('Tango &lt;b&gt;&amp; &quot;you&quot;&lt;/b&gt;');
    expect(out).not.toContain('<b>');
  });

  it('leaves out the WhatsApp block, price and banner when empty', () => {
    const out = eventEmail({ ...ev, whatsapp: '', price: '', banner: undefined });
    expect(out.html).not.toContain('WhatsApp');
    expect(out.html).not.toContain('Price');
    expect(out.html).not.toContain('banner.jpg');
    expect(out.text).not.toContain('WhatsApp');
  });

  it('sends emoji as HTML entities (GmailApp turns them into "?") and keeps them out of subject and text', () => {
    const out = eventEmail({ ...ev, subject: 'See you 💃 soon', checklist: ['Bring snacks 🍪'] });
    expect(out.html).toContain('&#x1F4C5; Date');
    expect(out.html).toContain('Bring snacks &#x1F36A;');
    expect(out.html).not.toMatch(/[\u{10000}-\u{10FFFF}]/u);
    expect(out.subject).toBe('See you soon');
    expect(out.text).toContain('- Bring snacks');
    expect(out.text).not.toMatch(/[\u{10000}-\u{10FFFF}]/u);
  });

  it('asks buyers to pass the email on in the default first paragraph', () => {
    expect(html).toContain(
      'with you on 17 January. Bought a ticket for a friend? Please pass this email on to them.'
    );
    expect(eventEmail({ ...ev, intro: 'Custom intro.' }).html).not.toContain('Bought a ticket');
  });

  it('falls back to the default checklist', () => {
    expect(eventEmail({ ...ev, checklist: [] }).html).toContain(DEFAULT_CHECKLIST[0]);
  });

  it('writes a plain-text version with clean links and no blank conditionals', () => {
    expect(text).toContain('Location: Heilandt Kaffeerösterei, Ehrenstraße 1, 50672 Köln');
    expect(text).toContain('Apple Calendar / Outlook: https://tangogarden.de/event/heilandt-tango.ics');
    expect(text).toContain('- Bring water.');
    expect(text).not.toMatch(/\n\n\n/);
  });
});

describe('the event calendar file', () => {
  it('is a single one-off VEVENT at Cologne time', () => {
    const { course, events } = icsInput(validateEvent(input).event);
    const ics = buildIcs(course, events, { dtstamp: new Date('2026-12-01T10:00:00Z') });
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(ics).not.toContain('RRULE:FREQ=WEEKLY');
    expect(ics).toContain('DTSTART;TZID=Europe/Berlin:20270117T160000');
    expect(ics).toContain('UID:event-heilandt-tango@tangogarden.de');
  });
});

describe('extractEmails', () => {
  it('finds, lowercases and dedupes addresses in any text', () => {
    expect(
      extractEmails(['Name: Ana <Ana@Example.com>', 'ana@example.com', 'mailto:b.c@uni.de.', 'no email', 'x@y'])
    ).toEqual(['ana@example.com', 'b.c@uni.de']);
  });
});

/** A minimal .xlsx: a zip with deflated XML parts, as Excel and Google Sheets write them. */
function makeXlsx(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name);
    const data = deflateRawSync(Buffer.from(content));
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(Buffer.byteLength(content), 22);
    head.writeUInt16LE(nameBytes.length, 26);
    local.push(head, nameBytes, data);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(Buffer.byteLength(content), 24);
    dir.writeUInt16LE(nameBytes.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const dirBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dirBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...local, dirBytes, end]));
}

describe('xlsxCells', () => {
  const xlsx = makeXlsx({
    'xl/sharedStrings.xml':
      '<sst><si><t>Email Address</t></si><si><t>ana@example.com</t></si><si><r><t>b.c@</t></r><r><t>uni.de</t></r></si><si><t>Tom &amp; Co</t></si></sst>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42</v></c></row>' +
      '<row><c r="A2" t="s"><v>1</v></c><c r="B2" t="inlineStr"><is><t>Zoe@Mail.org</t></is></c></row>' +
      '<row><c r="A3" t="s"><v>2</v></c><c r="B3" t="s"><v>3</v></c><c r="C3"/></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml':
      '<worksheet><sheetData><row><c r="A1" t="str"><v>ana@example.com</v></c></row></sheetData></worksheet>',
  });

  it('reads shared, rich, inline and plain cells of every sheet', async () => {
    expect(await xlsxCells(xlsx)).toEqual([
      'Email Address',
      '42',
      'ana@example.com',
      'Zoe@Mail.org',
      'b.c@uni.de',
      'Tom & Co',
      'ana@example.com',
    ]);
  });

  it('feeds extractEmails', async () => {
    expect(extractEmails(await xlsxCells(xlsx))).toEqual(['ana@example.com', 'zoe@mail.org', 'b.c@uni.de']);
  });

  it('refuses a file that is not a zip', async () => {
    await expect(xlsxCells(new TextEncoder().encode('name,email\nAna,ana@example.com'))).rejects.toThrow('not an .xlsx');
  });
});
