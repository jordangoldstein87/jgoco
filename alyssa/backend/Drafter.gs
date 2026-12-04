/**
 * Alyssa's portal: the Gmail drafter. A SEPARATE Apps Script project from Code.gs.
 *
 * Deploy as a web app with "Execute as: User accessing the web app" and
 * "Who has access: Anyone with a Google account". It then runs as Alyssa, in her own Google account:
 * the first time, Google asks her to sign in and allow "manage drafts". The portal never sees her
 * password or a token.
 *
 * Flow: the portal stashes a draft with the main backend (Code.gs, action draft.stash) and opens
 * this page with ?id=<one-time id>. This page collects the draft from the main backend once and saves
 * it to her Gmail Drafts through the Gmail API. Nothing is sent.
 *
 * Script Properties (Project Settings): PORTAL_API = the main backend's /exec URL.
 * Manifest (appsscript.json) is in SETUP.md: it limits this project to gmail.compose,
 * userinfo.email and external requests.
 */

function doGet(e) {
  var id = String((e && e.parameter && e.parameter.id) || '');
  if (!/^[a-f0-9]{64}$/.test(id)) return page_('Nothing to save', 'Open this from the portal: press "Save to Gmail drafts" on an email.', '');
  var api = PropertiesService.getScriptProperties().getProperty('PORTAL_API');
  if (!api) return page_('Not set up yet', 'Jordan still needs to add PORTAL_API to this project\'s Script Properties.', '');
  var got;
  try {
    var res = UrlFetchApp.fetch(api, { method: 'post', contentType: 'text/plain', payload: JSON.stringify({ action: 'draft.take', id: id }), muteHttpExceptions: true, followRedirects: true });
    got = JSON.parse(res.getContentText());
  } catch (err) {
    return page_('Could not reach the portal', 'Try again from the portal in a minute.', '');
  }
  if (!got || !got.ok) return page_('That draft link has expired', (got && got.error) || 'Go back to the portal and press "Save to Gmail drafts" again.', '');
  var me = Session.getActiveUser().getEmail();
  try {
    saveDraft_(got.draft);
  } catch (err) {
    console.error(err);
    return page_('Gmail did not take the draft', 'Try again. If it keeps happening, use "Open in Gmail" in the portal instead.', '');
  }
  var link = 'https://mail.google.com/mail/?authuser=' + encodeURIComponent(me) + '#drafts';
  return page_('Saved to your Gmail drafts', (me ? 'In ' + me + '. ' : '') + 'Subject: "' + (got.draft.subject || '(no subject)') + '". Nothing was sent.', link);
}

function saveDraft_(d) {
  var enc = function (s) { return '=?UTF-8?B?' + Utilities.base64Encode(String(s), Utilities.Charset.UTF_8) + '?='; };
  var clean = function (s) { return String(s || '').replace(/[\r\n]+/g, ' ').trim(); };
  var mime = [
    d.to ? 'To: ' + clean(d.to) : null,
    'Subject: ' + enc(clean(d.subject)),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Utilities.base64Encode(String(d.body || ''), Utilities.Charset.UTF_8)
  ].filter(function (l) { return l !== null; }).join('\r\n');
  var res = UrlFetchApp.fetch('https://gmail.googleapis.com/gmail/v1/users/me/drafts', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    payload: JSON.stringify({ message: { raw: Utilities.base64EncodeWebSafe(mime, Utilities.Charset.UTF_8) } }),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() >= 300) throw new Error('Gmail ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
}

function esc_(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

function page_(title, msg, link) {
  var html = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex, nofollow">' +
    '<style>body{margin:0;font:16px/1.6 system-ui,-apple-system,sans-serif;background:#F8F5F0;color:#22303A;display:grid;place-items:center;min-height:100vh}' +
    '.c{max-width:420px;margin:24px;background:#fff;border:1px solid #12343f1f;border-radius:20px;padding:28px}h1{font:600 22px/1.2 Georgia,serif;color:#12343F;margin:0 0 10px}' +
    'a,button{display:inline-block;margin:14px 10px 0 0;padding:12px 20px;border-radius:999px;border:0;font:500 15px system-ui;text-decoration:none;cursor:pointer}' +
    'a{background:#12343F;color:#fff}button{background:#12343f12;color:#12343F}</style></head><body><div class="c"><h1>' + esc_(title) + '</h1><p>' + esc_(msg) + '</p>' +
    (link ? '<a href="' + esc_(link) + '" target="_blank" rel="noopener">Open my Gmail drafts</a>' : '') +
    '<button onclick="window.close()">Close this tab</button></div></body></html>';
  return HtmlService.createHtmlOutput(html).setTitle(title);
}
