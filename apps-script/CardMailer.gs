/**
 * Tango Garden card mailer.
 *
 * A small web endpoint that sends the emails of the card editor
 * (/gardeners-area/cards): the invoice to the buyer, with a PDF made here from
 * the invoice page, and the card email to the recipient, with the QR code
 * shown in the body (inline image cid:qr) and attached.
 * The tango-garden-gardeners Worker renders everything
 * (src/lib/card-emails.js) and POSTs it here; this script only sends, from the
 * Workspace bookings@ address, like the registration emails (Code.gs). Copies
 * stay in that account's Sent folder, which is also the archive of the
 * invoices that were sent.
 *
 * One-time setup (a standalone script, not the form-bound one):
 *   1. script.google.com > New project "Tango Garden card mailer", signed in as
 *      the account that can send as bookings@tangogarden.de. Paste this file.
 *   2. Project Settings > Script Properties: CARD_MAIL_SECRET = a long random
 *      value (the same one goes into the Worker: wrangler secret put CARD_MAIL_SECRET).
 *   3. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
 *      Authorise Gmail and Drive (Drive is what turns the invoice page into a PDF).
 *      Copy the web app URL (…/exec) into the Worker: wrangler secret put CARD_MAIL_URL.
 *   After changing this file: Deploy > Manage deployments > Edit > New version,
 *   so the URL stays the same.
 *
 * It also sends the event confirmations (/gardeners-area/emails), one email per
 * participant: body.send, see sendToEach_. Test drafts: body.draft, see createDraft_.
 * And it tells who already got one (body.contacted), see contacted_, and how many
 * got each event's email so far (body.sentCounts), see sentCounts_.
 *
 * "Anyone" can reach the URL, but without the secret nothing is sent.
 */

var FROM = 'bookings@tangogarden.de';
var REPLY_TO = 'hello@tangogarden.de';
var MAX_MESSAGES = 2;

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var secret = PropertiesService.getScriptProperties().getProperty('CARD_MAIL_SECRET');
    if (!secret || !sameText_(String(body.secret || ''), secret)) return reply_({ ok: false, error: 'unauthorized' });
    if (body.send) return reply_(sendToEach_(body.send));
    if (body.draft) return reply_(createDraft_(body.draft));
    if (body.contacted) return reply_(contacted_(body.contacted));
    if (body.sentCounts) return reply_(sentCounts_());

    var messages = body.messages || [];
    if (!messages.length || messages.length > MAX_MESSAGES) return reply_({ ok: false, error: 'no messages' });
    for (var i = 0; i < messages.length; i++) {
      if (!/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i.test(String(messages[i].to || ''))) {
        return reply_({ ok: false, error: 'invalid address: ' + messages[i].to });
      }
    }

    for (var j = 0; j < messages.length; j++) {
      var m = messages[j];
      var attachments = (m.attachments || []).map(function (a) {
        return Utilities.newBlob(Utilities.base64Decode(a.base64), a.mimeType, a.name);
      });
      if (m.pdf) {
        attachments.push(
          Utilities.newBlob(m.pdf.html, 'text/html', 'invoice.html').getAs('application/pdf').setName(m.pdf.name)
        );
      }
      var inlineImages = {};
      (m.inlineImages || []).forEach(function (img) {
        inlineImages[img.cid] = Utilities.newBlob(Utilities.base64Decode(img.base64), img.mimeType, img.name);
      });
      GmailApp.sendEmail(m.to, m.subject, plainText_(m.kind), {
        htmlBody: m.html,
        attachments: attachments,
        inlineImages: inlineImages,
        name: 'Tango Garden',
        from: FROM,
        replyTo: REPLY_TO,
      });
    }
    return reply_({ ok: true, sent: messages.length });
  } catch (err) {
    console.error(err);
    return reply_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

/**
 * Event confirmations (/gardeners-area/emails): one email per participant, sent
 * right away, addressed only to them, so no copy reaches our own inbox.
 * Nobody gets an event's email twice, even if a list is uploaded again or two
 * people send at once: everyone who already got it is skipped here (unless
 * s.again). Each email gets the Gmail label LABEL, which is how contacted_ and
 * sentCounts_ find it later. Gmail's search can lag behind, so the last hours'
 * sends are also remembered as hashes in the script's cache.
 * s: { slug, to: [addresses], again, subject, html, text }
 */
var MAX_SEND = 20; // per request; the editor sends longer lists in parts
var LABEL = 'event-confirmations';

function sendToEach_(s) {
  var to = s.to || [];
  if (!to.length || to.length > MAX_SEND) return { ok: false, error: 'between 1 and ' + MAX_SEND + ' recipients at a time' };
  for (var i = 0; i < to.length; i++) {
    if (!EMAIL_RE_.test(String(to[i]))) return { ok: false, error: 'invalid address: ' + to[i] };
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(60000);
  try {
    var known = {};
    if (!s.again) {
      var before = contacted_({ slug: s.slug });
      if (!before.ok) return before;
      before.addresses.forEach(function (a) {
        known[a] = true;
      });
    }
    var cache = CacheService.getScriptCache();
    var label = GmailApp.getUserLabelByName(LABEL) || GmailApp.createLabel(LABEL);
    var options = { htmlBody: String(s.html || ''), name: 'Tango Garden Team', from: FROM, replyTo: REPLY_TO };
    var result = { ok: true, sent: [], skipped: [], failed: [] };
    to.forEach(function (address) {
      var a = String(address).toLowerCase();
      var key = sentKey_(s.slug, a);
      if (!s.again && (known[a] || cache.get(key))) return result.skipped.push(a);
      known[a] = true;
      var draft = null;
      var message;
      try {
        // Through a draft, because sending one gives the message back, for the label.
        draft = GmailApp.createDraft(a, String(s.subject || ''), String(s.text || ''), options);
        message = draft.send();
      } catch (err) {
        console.error(err);
        result.failed.push({ to: a, error: String(err && err.message ? err.message : err) });
        try {
          if (draft) draft.deleteDraft();
        } catch (ignored) {
          // The draft is gone already.
        }
        return;
      }
      result.sent.push(a);
      try {
        cache.put(key, '1', 21600); // 6 hours, the longest there is
        message.getThread().addLabel(label);
      } catch (err) {
        console.error('label', err); // the email is out: never report it as failed
      }
    });
    return result;
  } finally {
    lock.releaseLock();
  }
}

function sentKey_(slug, address) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, slug + ' ' + address));
}

/**
 * Makes a Gmail draft instead of sending: the test of an event confirmation, to
 * the signed-in team member. (Until December 2026 also the real ones, with
 * everyone in BCC and To = bookings@ itself.)
 */
var MAX_BCC = 450;
var EMAIL_RE_ = /^[^\s@<>"',;:()]+@[^\s@<>"',;:()]+\.[a-z]{2,}$/i;

function createDraft_(d) {
  var to = String(d.to || FROM);
  var bcc = d.bcc || [];
  if (!EMAIL_RE_.test(to)) return { ok: false, error: 'invalid address: ' + to };
  if (bcc.length > MAX_BCC) return { ok: false, error: 'too many recipients (at most ' + MAX_BCC + ')' };
  for (var i = 0; i < bcc.length; i++) {
    if (!EMAIL_RE_.test(String(bcc[i]))) return { ok: false, error: 'invalid address: ' + bcc[i] };
  }
  var options = { htmlBody: String(d.html || ''), name: 'Tango Garden Team', from: FROM, replyTo: REPLY_TO };
  if (bcc.length) options.bcc = bcc.join(',');
  var draft = GmailApp.createDraft(to, String(d.subject || ''), String(d.text || ''), options);
  return { ok: true, draftId: draft.getId(), messageId: draft.getMessage().getId(), recipients: bcc.length };
}

/**
 * Who already got an event's confirmation: the addresses on every message from
 * bookings@ with our label (sendToEach_) or to itself (the BCC drafts until
 * December 2026) whose body links the event's calendar file. Read from Sent and from drafts still waiting,
 * so nothing has to be stored, and editing the subject in Gmail doesn't matter.
 * Emails made by hand count too if their subject says "You're in" and they link
 * <slug>.ics (ESN, Dec 2026: /calendar/esn-tango-class-13-dec.ics).
 * [TEST] drafts don't count.
 */
function contacted_(c) {
  var slug = String(c.slug || '');
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return { ok: false, error: 'invalid event' };
  var link = '/' + slug + '.ics';
  var query = '(in:sent OR in:drafts) from:' + FROM + ' (label:' + LABEL + ' OR to:' + FROM + ' OR subject:"You\'re in")';
  var found = {};
  for (var start = 0; ; start += 100) {
    var threads = GmailApp.search(query, start, 100);
    GmailApp.getMessagesForThreads(threads).forEach(function (messages) {
      messages.forEach(function (m) {
        if (m.isInTrash() || m.getFrom().toLowerCase().indexOf(FROM) < 0) return;
        if (m.getSubject().indexOf('[TEST]') === 0 || m.getBody().indexOf(link) < 0) return;
        var all = [m.getTo(), m.getCc(), m.getBcc()].join(',').toLowerCase();
        (all.match(/[^\s@<>"',;:()]+@[^\s@<>"',;:()]+\.[a-z]{2,}/g) || []).forEach(function (a) {
          found[a] = true;
        });
      });
    });
    if (threads.length < 100) break;
  }
  return { ok: true, addresses: Object.keys(found) };
}

/**
 * How many people got each event's participant email so far: per calendar link
 * (<slug>.ics) in the body, the different addresses on the messages actually
 * sent from bookings@ (drafts still waiting and [TEST] drafts don't count).
 * Same messages as contacted_, so emails made by hand count too.
 */
function sentCounts_() {
  var query = 'in:sent from:' + FROM + ' (label:' + LABEL + ' OR to:' + FROM + ' OR subject:"You\'re in")';
  var people = {}; // slug -> { address: true }
  for (var start = 0; ; start += 100) {
    var threads = GmailApp.search(query, start, 100);
    GmailApp.getMessagesForThreads(threads).forEach(function (messages) {
      messages.forEach(function (m) {
        if (m.isDraft() || m.isInTrash() || m.getFrom().toLowerCase().indexOf(FROM) < 0) return;
        if (m.getSubject().indexOf('[TEST]') === 0) return;
        var slugs = {};
        (m.getBody().match(/tangogarden\.de\/(?:event|calendar)\/[a-z0-9-]+\.ics/g) || []).forEach(function (l) {
          slugs[l.replace(/^.*\/|\.ics$/g, '')] = true;
        });
        var all = [m.getTo(), m.getCc(), m.getBcc()].join(',').toLowerCase();
        var addresses = (all.match(/[^\s@<>"',;:()]+@[^\s@<>"',;:()]+\.[a-z]{2,}/g) || []).filter(function (a) {
          return a !== FROM;
        });
        Object.keys(slugs).forEach(function (slug) {
          people[slug] = people[slug] || {};
          addresses.forEach(function (a) {
            people[slug][a] = true;
          });
        });
      });
    });
    if (threads.length < 100) break;
  }
  var counts = {};
  Object.keys(people).forEach(function (slug) {
    counts[slug] = Object.keys(people[slug]).length;
  });
  return { ok: true, counts: counts };
}

function reply_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Compares without stopping at the first difference. */
function sameText_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function plainText_(kind) {
  return kind === 'invoice'
    ? 'Thank you for giving tango! Your invoice is attached as a PDF. Questions? Just reply, or write to hello@tangogarden.de'
    : 'Someone has a little tango card for you. This email is best viewed in a mail app that supports HTML. Questions? Write to hello@tangogarden.de';
}
