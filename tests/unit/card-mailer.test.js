import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';

/** Runs the real CardMailer.gs against a small stand-in for Gmail: nothing is ever sent. */
const CODE = readFileSync(new URL('../../apps-script/CardMailer.gs', import.meta.url), 'utf8');
const HTML = '<a href="https://tangogarden.de/event/pop-up.ics">Calendar</a>';

function mailer({ searchLags = false } = {}) {
  const mails = []; // everything in Sent
  const cache = new Map();
  const state = { fail: '', labelFails: false, query: '' };
  const message = (m) => ({
    isInTrash: () => false,
    isDraft: () => false,
    getFrom: () => 'Tango Garden Team <bookings@tangogarden.de>',
    getSubject: () => m.subject,
    getBody: () => m.options.htmlBody,
    getTo: () => m.to,
    getCc: () => '',
    getBcc: () => m.options.bcc ?? '',
    getThread: () => ({
      addLabel: () => {
        if (state.labelFails) throw new Error('label');
        m.label = true;
      },
    }),
  });
  const world = {
    console: { error() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => 's3cret' }) },
    ContentService: { createTextOutput: (text) => ({ setMimeType: () => text }), MimeType: {} },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v) }) },
    Utilities: {
      DigestAlgorithm: {},
      computeDigest: (_, text) => createHash('sha256').update(text).digest(),
      base64Encode: (b) => b.toString('base64'),
    },
    GmailApp: {
      getUserLabelByName: () => null,
      createLabel: (name) => name,
      sendEmail: (to, subject, text, options) => mails.push({ to, subject, text, options, test: true }),
      createDraft: (to, subject, text, options) => ({
        send() {
          if (to === state.fail) throw new Error('quota');
          const m = { to, subject, text, options };
          mails.push(m);
          return message(m);
        },
        deleteDraft() {},
      }),
      search: (query, start) => {
        state.query = query;
        const found = searchLags ? [] : mails.filter((m) => m.label || m.to === 'bookings@tangogarden.de' || m.subject.includes("You're in"));
        return start ? [] : found;
      },
      getMessagesForThreads: (threads) => threads.map((m) => [message(m)]),
    },
  };
  vm.runInNewContext(CODE, world);
  const post = (body) => JSON.parse(world.doPost({ postData: { contents: JSON.stringify({ secret: 's3cret', ...body }) } }));
  const send = (to, over = {}) => post({ send: { slug: 'pop-up', to, subject: 'See you soon', html: HTML, text: 'x', ...over } });
  return { mails, cache, state, post, send };
}

describe('CardMailer.gs, event confirmations', () => {
  let m;
  beforeEach(() => (m = mailer()));

  it('sends one email per person, only to them', () => {
    expect(m.send(['ana@example.com', 'b@uni.de'])).toEqual({ ok: true, sent: ['ana@example.com', 'b@uni.de'], skipped: [], failed: [] });
    expect(m.mails.map((x) => x.to)).toEqual(['ana@example.com', 'b@uni.de']);
    for (const x of m.mails) {
      expect(x.options).toMatchObject({ from: 'bookings@tangogarden.de', replyTo: 'hello@tangogarden.de' });
      expect(x.options.bcc ?? x.options.cc).toBeUndefined();
    }
  });

  it('never sends twice, also when the list comes again or repeats someone', () => {
    m.send(['ana@example.com', 'Ana@Example.com']);
    m.cache.clear(); // later than the cache remembers: the label in Gmail is enough
    expect(m.send(['ana@example.com', 'new@uni.de'])).toMatchObject({ sent: ['new@uni.de'], skipped: ['ana@example.com'] });
    expect(m.mails).toHaveLength(2);
    expect(m.post({ contacted: { slug: 'pop-up' } }).addresses.sort()).toEqual(['ana@example.com', 'new@uni.de']);
    expect(m.post({ sentCounts: true }).counts).toEqual({ 'pop-up': 2 });
    expect(m.state.query).toContain('label:event-confirmations');
  });

  it('never sends twice while Gmail search is behind, and keeps no readable address', () => {
    m = mailer({ searchLags: true });
    m.send(['ana@example.com']);
    expect(m.send(['ana@example.com']).skipped).toEqual(['ana@example.com']);
    expect([...m.cache.keys()].join()).not.toContain('ana');
  });

  it('still knows the older BCC emails', () => {
    m.mails.push({ to: 'bookings@tangogarden.de', subject: 'Hi', options: { htmlBody: HTML, bcc: 'old@example.com' } });
    expect(m.send(['old@example.com'])).toMatchObject({ sent: [], skipped: ['old@example.com'] });
  });

  it('sends again only when asked, and another event is separate', () => {
    m.send(['ana@example.com']);
    expect(m.send(['ana@example.com'], { again: true }).sent).toHaveLength(1);
    expect(m.send(['ana@example.com'], { slug: 'other' }).sent).toHaveLength(1);
  });

  it('reports who failed and sends to the others; a failed label is not a failed email', () => {
    m.state.fail = 'bad@example.com';
    m.state.labelFails = true;
    expect(m.send(['bad@example.com', 'ana@example.com'])).toMatchObject({ sent: ['ana@example.com'], failed: [{ to: 'bad@example.com', error: 'quota' }] });
    m.state.fail = '';
    expect(m.send(['bad@example.com', 'ana@example.com'])).toMatchObject({ sent: ['bad@example.com'], skipped: ['ana@example.com'] });
  });

  it('sends the test to the team member only, and it never counts', () => {
    expect(m.post({ test: { to: 'team@tangogarden.de', subject: '[TEST] See you soon', html: HTML, text: 'x' } })).toEqual({ ok: true });
    expect(m.mails).toMatchObject([{ to: 'team@tangogarden.de', options: { from: 'bookings@tangogarden.de' } }]);
    expect(m.post({ test: { to: 'a@b.de', subject: 'See you soon', html: HTML } }).ok).toBe(false);
    expect(m.post({ contacted: { slug: 'pop-up' } }).addresses).toEqual([]);
  });

  it('refuses a wrong secret, bad addresses and long lists', () => {
    expect(m.post({ secret: 'no', send: { slug: 'pop-up', to: ['a@b.de'] } }).error).toBe('unauthorized');
    expect(m.send(['a@b.de,c@d.de']).ok).toBe(false);
    expect(m.send(Array.from({ length: 21 }, (_, i) => `p${i}@b.de`)).ok).toBe(false);
    expect(m.mails).toHaveLength(0);
  });
});
