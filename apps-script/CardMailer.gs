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
