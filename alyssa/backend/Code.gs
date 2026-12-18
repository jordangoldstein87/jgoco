/**
 * The job-search portal backend (jgoco.me/alyssa/).
 *
 * One Apps Script web app, deployed "Execute as: me" and "Who has access: Anyone".
 * The page sends every request as a POST with a JSON body: { action, pass, ...data }.
 *
 * Nothing secret lives in this file. Set these in Project Settings -> Script Properties:
 *   SHEET_ID           the job leads spreadsheet
 *   PASSCODE           what Alyssa types on the portal's gate
 *   ANTHROPIC_API_KEY  for the AI read, tailoring, outreach drafts and the contact finder
 * Optional:
 *   HOME_ORIGIN        where commutes start, e.g. her neighborhood (never in this file)
 *   SEARCH_GOAL        what she is looking for, in one phrase, for the AI prompts
 *   AI_DAILY_LIMIT     AI calls allowed per day (default 40)
 *   HUNTER_API_KEY     turns on "Verify" for emails (hunter.io email verifier)
 *   MAPS_API_KEY       Google Maps Platform key (Routes API + Places API (New)) for live-traffic
 *                      commutes and exact office addresses; without it the built-in Maps service is used
 *
 * The Leads tab's columns A-L belong to the nightly agent and are never reordered, renamed or
 * inserted into. The portal writes Status (column I) and its own columns from M onward, which it
 * finds by their header names in row 1. "Find new jobs" (jobs.scan) appends new rows in the same
 * A-L layout the nightly agent uses and never changes existing rows. The "Under 90K" and "Other Paths"
 * tabs (roles outside HR that use her people and hospitality operations background) share that layout. Everything else lives in tabs
 * this script creates.
 */

var MODEL = 'claude-sonnet-5-5';
var API_URL = 'https://api.anthropic.com/v1/messages';
var TZ = 'America/Los_Angeles';

var LEADS_TAB = 'Leads';
var LOW_TAB = 'Under 90K';
var OTHER_TAB = 'Other Paths';
var BASE_TAB = 'Base Resume';
var TAILORED_TAB = 'Tailored Resumes';
var READS_TAB = 'AI Reads';
var CONTACTS_TAB = 'Contacts';
var APOLLO_TAB = 'Apollo';
var OUTREACH_TAB = 'Outreach';
var COMPANY_TAB = 'Company Reads';
var COMMUTE_TAB = 'Commutes';
var KINDS_TAB = 'Company Kinds';
var PAYEST_TAB = 'Pay Estimates';
var REMOVED_TAB = 'Removed';
var LINKS_TAB = 'Link Checks';

var STATUSES = ['To check', 'Applied', 'Interviewing', 'Pass'];
// Columns A-L, in the nightly agent's order. Read by position, never written except Status (I).
var FIXED = ['role', 'company', 'fit', 'pay', 'location', 'what', 'how', 'link', 'status', 'notes', 'dateFound', 'emailed'];
var STATUS_COL = 9; // I
// The portal's own columns (M onward), found or created by header name.
var PORTAL_COLS = {
  id: 'Portal ID',
  starred: 'Starred',
  applied: 'Date applied',
  followUp: 'Follow-up date',
  privateNotes: 'Private notes',
  updated: 'Portal updated'
};

/* ---------- entry points ---------- */

function doGet() {
  return json_({ ok: true, app: 'alyssa-portal' });
}

function doPost(e) {
  var req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'That request could not be read.' });
  }
  try {
    // The Gmail drafter (Drafter.gs, its own project) collects a stashed draft by its one-time id.
    if (req.action === 'draft.take') return json_(takeDraft_(req.id));
    var gate = checkPass_(req.pass);
    if (gate) return json_(gate);
    var fn = ACTIONS[req.action];
    if (!fn) return json_({ ok: false, error: 'Unknown action.' });
    var out = fn(req) || {};
    if (out.ok === undefined) out.ok = true;
    return json_(out);
  } catch (err) {
    console.error(err && err.stack || err);
    return json_({ ok: false, error: friendly_(err) });
  }
}

var ACTIONS = {
  ping: function () { return { ok: true, ai: !!prop_('ANTHROPIC_API_KEY'), verify: !!prop_('HUNTER_API_KEY'), apollo: !!prop_('APOLLO_API_KEY'), home: !!prop_('HOME_ORIGIN'), aiLeft: aiLeft_() }; },
  leads: function () { return { leads: withKinds_(readLeads_()), aiLeft: aiLeft_(), verify: !!prop_('HUNTER_API_KEY'), apollo: !!prop_('APOLLO_API_KEY') }; },
  'companies.kinds': function () { var k = companyKinds_(), p = payEstimates_(); return { kinds: k, payEst: p, aiLeft: aiLeft_() }; },
  'job.remove': function (r) { return removeLead_(r.id, !!r.undo); },
  'links.check': function () { linkChecks_(notRemoved_(), false); return { leads: withKinds_(readLeads_()) }; },
  update: function (r) { return { lead: updateLead_(r.id, r.fields || {}) }; },
  'resume.get': function (r) { return getResume_(r.leadId); },
  'resume.save': function (r) { return saveResume_(r); },
  'ai.read': function (r) { return aiRead_(r.id, !!r.refresh); },
  'ai.tailor': function (r) { return aiTailor_(r.id, r.resume); },
  'ai.outreach': function (r) { return aiOutreach_(r.id, r.contact || {}, r.kind || 'recruiter', r.note || ''); },
  'ai.company': function (r) { return companyRead_(r.id, !!r.refresh); },
  'commute': function (r) { return commute_(r.id, !!r.refresh); },
  'job.peek': function (r) {
    var rd = cached_(READS_TAB, r.id), co = cached_(COMPANY_TAB, r.id);
    return { read: rd && rd.voice === 'you' ? rd : null, company: co && co.voice === 'you' ? co : null, contacts: cached_(CONTACTS_TAB, r.id), apollo: cached_(APOLLO_TAB, r.id), outreach: listOutreach_(r.id), aiLeft: aiLeft_(), apolloOn: !!prop_('APOLLO_API_KEY') };
  },
  'contacts.find': function (r) { return findContacts_(r.id, !!r.refresh); },
  'contacts.verify': function (r) { return verifyEmail_(r.email); },
  'apollo.dig': function (r) { return apolloDig_(r.id, !!r.refresh, r.domain || ''); },
  'apollo.reveal': function (r) { return apolloReveal_(r.id, r.personId); },
  'outreach.log': function (r) { return logOutreach_(r); },
  'outreach.list': function (r) { return { items: listOutreach_(r.id) }; },
  'draft.stash': function (r) { return stashDraft_(r); },
  'jobs.scan': function (r) { return scanJobs_(r && r.mode === 'other' ? 'other' : 'main'); }
};

/* ---------- auth, limits, plumbing ---------- */

function checkPass_(pass) {
  var want = prop_('PASSCODE');
  if (!want) return { ok: false, error: 'The portal is not set up yet (no passcode in Script Properties).' };
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('fails') || 0);
  if (fails >= 25) return { ok: false, error: 'Too many wrong passcodes. Try again in 15 minutes.', code: 'locked' };
  if (typeof pass !== 'string' || !same_(pass, want)) {
    cache.put('fails', String(fails + 1), 900);
    return { ok: false, error: 'That passcode did not work.', code: 'passcode' };
  }
  return null;
}

// Compares without stopping at the first different character.
function same_(a, b) {
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function friendly_(err) {
  var m = String(err && err.message || err);
  if (/^USER:/.test(m)) return m.slice(5);
  if (/Address unavailable|DNS|timed out|Timeout/i.test(m)) return 'The connection timed out. Try again in a minute.';
  if (/openById|not found|permission/i.test(m)) return 'The portal could not open the Sheet. Check SHEET_ID and that the script owner can edit it.';
  return 'Something went wrong on the server. Try again, and tell Jordan if it keeps happening.';
}

function userErr_(m) { return new Error('USER:' + m); }

function ss_() {
  var id = prop_('SHEET_ID');
  if (!id) throw userErr_('The portal is not set up yet (no SHEET_ID in Script Properties).');
  return SpreadsheetApp.openById(id);
}

function tab_(name, headers) {
  var ss = ss_();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    if (headers) {
      sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
      sh.setFrozenRows(1);
    }
  }
  return sh;
}

function today_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
function now_() { return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm:ss"); }

function dateStr_(v) {
  if (!v) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return isNaN(v) ? '' : Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  var s = String(v).trim();
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[0];
  var d = new Date(s);
  return isNaN(d) ? s : Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function aiLeft_() {
  var limit = Number(prop_('AI_DAILY_LIMIT') || 40);
  var used = Number(prop_('AI_USED_' + today_()) || 0);
  return Math.max(0, limit - used);
}

// Counts one AI call against today's limit, or refuses with a friendly message.
var WARMING_ = false;

function spendAi_() {
  if (!prop_('ANTHROPIC_API_KEY')) throw userErr_('AI is not set up yet (no ANTHROPIC_API_KEY in Script Properties).');
  if (WARMING_) return;
  withLock_(function () {
    var props = PropertiesService.getScriptProperties();
    var key = 'AI_USED_' + today_();
    var limit = Number(props.getProperty('AI_DAILY_LIMIT') || 40);
    var used = Number(props.getProperty(key) || 0);
    if (used >= limit) throw userErr_('That is all ' + limit + ' AI requests for today. They reset at midnight.');
    props.setProperty(key, String(used + 1));
    // Old counters are not needed after a day.
    Object.keys(props.getProperties()).forEach(function (k) {
      if (/^AI_USED_/.test(k) && k !== key) props.deleteProperty(k);
    });
  });
}

/* ---------- Leads ---------- */

function portalCols_(sh) {
  var lastCol = Math.max(sh.getLastColumn(), 12);
  var head = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  var cols = {};
  Object.keys(PORTAL_COLS).forEach(function (k) {
    for (var c = 12; c < head.length; c++) { // only M onward
      if (String(head[c]).trim() === PORTAL_COLS[k]) { cols[k] = c + 1; return; }
    }
  });
  var missing = Object.keys(PORTAL_COLS).filter(function (k) { return !cols[k]; });
  if (missing.length) {
    var next = lastCol + 1;
    missing.forEach(function (k) {
      sh.getRange(1, next).setValue(PORTAL_COLS[k]).setFontWeight('bold');
      cols[k] = next++;
    });
  }
  return cols;
}

function linkOf_(formula, rich, value) {
  var m = String(formula || '').match(/HYPERLINK\(\s*"([^"]+)"/i);
  if (m) return m[1];
  var u = rich && rich.getLinkUrl && rich.getLinkUrl();
  if (u) return u;
  var v = String(value || '').trim();
  return /^https?:\/\//i.test(v) ? v : '';
}

/* Two lists with the same A–L layout: Leads (the main search) and "Under 90K" (lower-paying roles the
   nightly scan keeps apart). The second tab is optional. */
function readLeads_() {
  return withLock_(function () {
    var main = readTab_(LEADS_TAB, 'main');
    if (main === null) throw userErr_('The Sheet has no "Leads" tab.');
    return main.concat(readTab_(LOW_TAB, 'low') || [], readTab_(OTHER_TAB, 'other') || []);
  });
}

function readTab_(name, list) {
  {
    var sh = ss_().getSheetByName(name);
    if (!sh) return null;
    var cols = portalCols_(sh);
    var n = sh.getLastRow() - 1;
    if (n < 1) return [];
    var width = sh.getLastColumn();
    var rng = sh.getRange(2, 1, n, width);
    var vals = rng.getValues();
    var links = sh.getRange(2, 8, n, 1);
    var formulas = links.getFormulas();
    var rich = links.getRichTextValues();
    var newIds = [];
    var out = [];
    vals.forEach(function (row, i) {
      if (!String(row[0]).trim() && !String(row[1]).trim()) return;
      var lead = { row: i + 2, list: list, tab: name };
      FIXED.forEach(function (f, c) { lead[f] = row[c] instanceof Date ? dateStr_(row[c]) : String(row[c] == null ? '' : row[c]).trim(); });
      lead.dateFound = dateStr_(row[10]);
      lead.link = linkOf_(formulas[i][0], rich[i][0], row[7]);
      var id = String(row[cols.id - 1] || '').trim();
      if (!id) { id = 'L' + Utilities.getUuid().replace(/-/g, '').slice(0, 10); newIds.push([i + 2, id]); }
      lead.id = id;
      lead.starred = row[cols.starred - 1] === true || /^(true|yes|1|★)$/i.test(String(row[cols.starred - 1]));
      lead.applied = dateStr_(row[cols.applied - 1]);
      lead.followUp = dateStr_(row[cols.followUp - 1]);
      lead.privateNotes = String(row[cols.privateNotes - 1] || '');
      lead.updated = row[cols.updated - 1] instanceof Date ? Utilities.formatDate(row[cols.updated - 1], TZ, "yyyy-MM-dd'T'HH:mm:ss") : String(row[cols.updated - 1] || '');
      out.push(lead);
    });
    // New rows from the nightly agent get a stable id in the portal's own column.
    newIds.forEach(function (p) { sh.getRange(p[0], cols.id).setValue(p[1]); });
    return out;
  }
}

function findLead_(id) {
  var all = readLeads_();
  for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
  throw userErr_('That lead is no longer in the Sheet. Reload the page.');
}

function updateLead_(id, f) {
  var lead = findLead_(id);
  return withLock_(function () {
    var sh = ss_().getSheetByName(lead.tab || LEADS_TAB);
    var cols = portalCols_(sh);
    // Find the row again by id under the lock, in case rows moved.
    var ids = sh.getRange(2, cols.id, Math.max(sh.getLastRow() - 1, 1), 1).getValues();
    var row = 0;
    for (var i = 0; i < ids.length; i++) if (String(ids[i][0]).trim() === id) { row = i + 2; break; }
    if (!row) throw userErr_('That lead is no longer in the Sheet. Reload the page.');
    if (f.status !== undefined) {
      if (STATUSES.indexOf(f.status) < 0) throw userErr_('Unknown status.');
      sh.getRange(row, STATUS_COL).setValue(f.status);
      lead.status = f.status;
      if (f.status === 'Applied' && !lead.applied && f.applied === undefined) f.applied = today_();
    }
    var dateOk = function (s) { return s === '' || /^\d{4}-\d{2}-\d{2}$/.test(s); };
    if (f.applied !== undefined) { if (!dateOk(f.applied)) throw userErr_('Dates look like 2026-12-04.'); sh.getRange(row, cols.applied).setValue(f.applied ? "'" + f.applied : ''); lead.applied = f.applied; }
    if (f.followUp !== undefined) { if (!dateOk(f.followUp)) throw userErr_('Dates look like 2026-12-04.'); sh.getRange(row, cols.followUp).setValue(f.followUp ? "'" + f.followUp : ''); lead.followUp = f.followUp; }
    if (f.privateNotes !== undefined) { var t = String(f.privateNotes).slice(0, 20000); sh.getRange(row, cols.privateNotes).setValue(t); lead.privateNotes = t; }
    if (f.starred !== undefined) { sh.getRange(row, cols.starred).setValue(!!f.starred); lead.starred = !!f.starred; }
    lead.updated = now_();
    sh.getRange(row, cols.updated).setValue("'" + lead.updated);
    return lead;
  });
}

/* ---------- Resume ---------- */

function cell_(v) { return String(v == null ? '' : v).trim(); }

/* The Base Resume tab is Section | Item | Detail | Content. The parser accepts a few shapes and remembers
   which one it saw, so saving writes the tab back the way it was:
   - bullets marked "bullet" in Item (label in Detail) or in Detail (a "Lead-in: text" in Content)
   - a role as Title | "Employer | Location | Dates" in Detail, or Title | Employer | Location/Dates, or "role" rows
   - skills, certifications and awards as one ";"-separated row or one row each */
var BULLET_LEAD_ = /^([^:.]{3,60}):\s+([\s\S]*)$/;
function splitList_(s) {
  var sep = /;/.test(s) ? ';' : /\|/.test(s) ? '|' : /•/.test(s) ? '•' : (s.split(',').length > 2 ? ',' : '');
  if (!sep) return null;
  return { join: sep === ',' ? ', ' : sep === '|' ? ' | ' : sep + ' ', items: s.split(sep).map(function (x) { return x.trim(); }).filter(String) };
}

function parseResume_(rows) {
  var r = { header: {}, _headerLabels: {}, _headerSeq: [], headerOther: [], summary: '', skills: [], experience: [], education: [], certifications: [], awards: [], notes: [], extra: [], _skillsJoin: '', _listJoin: {} };
  var role = null;
  var summary = [];
  rows.forEach(function (row) {
    var sec = cell_(row[0]).toLowerCase(), item = cell_(row[1]), detail = cell_(row[2]), content = cell_(row[3]);
    if (!sec && !item && !detail && !content) return;
    if (/^header/.test(sec)) {
      var k = item.toLowerCase();
      var key = /name/.test(k) ? 'name' : /cred|cert|designation/.test(k) ? 'credentials' : /locat|city|address/.test(k) ? 'location'
        : /mail/.test(k) ? 'email' : /phone|tel|mobile/.test(k) ? 'phone' : /linked|url|web/.test(k) ? 'linkedin'
        : /head|tag|banner|title|brand/.test(k) ? 'headline' : '';
      var val = content || detail;
      if (key && !r.header[key]) { r.header[key] = val; r._headerLabels[key] = [item, content ? detail : '', content ? 'content' : 'detail']; r._headerSeq.push(key); }
      else { r._headerSeq.push(r.headerOther.length); r.headerOther.push({ item: item, detail: detail, content: content }); }
    } else if (/^summ/.test(sec)) {
      summary.push(content || detail || item);
    } else if (/^skill|^areas|^expert/.test(sec)) {
      var s = content || item || detail, L = splitList_(s);
      if (L) { r._skillsJoin = L.join; r.skills = r.skills.concat(L.items); }
      else if (s) r.skills.push(s);
    } else if (/^exp|^work|^prof/.test(sec)) {
      if (item.toLowerCase() === 'bullet' || (!item && detail.toLowerCase() === 'bullet')) {
        if (!role) { role = { title: '', org: '', meta: '', bullets: [] }; r.experience.push(role); }
        if (item) role.bullets.push({ label: detail, text: content });
        else {
          r._bulletInDetail = true;
          var m = content.match(BULLET_LEAD_);
          role.bullets.push(m ? { label: m[1], text: m[2] } : { label: '', text: content });
        }
      } else if (item.toLowerCase() === 'role') {
        role = { title: detail, org: '', meta: content, bullets: [], _shape: 'role' };
        r.experience.push(role);
      } else if (!content && / \| /.test(detail)) {
        var parts = detail.split(/\s+\|\s+/);
        role = { title: item, org: parts[0], meta: parts.slice(1).join(' | '), bullets: [], _shape: 'piped' };
        r.experience.push(role);
      } else {
        role = { title: item, org: detail, meta: content, bullets: [] };
        r.experience.push(role);
      }
    } else if (/^educ|^cert|^licen|^award|^honor/.test(sec)) {
      var list = /^educ/.test(sec) ? 'education' : /^award|^honor/.test(sec) ? 'awards' : 'certifications';
      var LL = !item && !detail && /;/.test(content) ? splitList_(content) : null;
      if (LL) { r._listJoin[list] = LL.join; LL.items.forEach(function (x) { r[list].push({ item: '', detail: '', content: x }); }); }
      else r[list].push({ item: item, detail: detail, content: content });
    }
    else if (/^note/.test(sec)) r.notes.push({ item: item, detail: detail, content: content });
    else r.extra.push([cell_(row[0]), item, detail, content]);
  });
  r.summary = summary.join('\n');
  return r;
}

function resumeToRows_(r) {
  var rows = [];
  var H = r.header || {};
  var NAMES = { name: 'Name', credentials: 'Credentials', location: 'Location', email: 'Email', phone: 'Phone', linkedin: 'LinkedIn', headline: 'Headline' };
  var other = r.headerOther || [], seq = (r._headerSeq || []).slice();
  Object.keys(NAMES).forEach(function (k) { if (seq.indexOf(k) < 0) seq.push(k); });           // fields added in the editor
  other.forEach(function (o, i) { if (seq.indexOf(i) < 0) seq.push(i); });
  seq.forEach(function (k) {
    if (typeof k === 'number') { var o = other[k]; if (o) rows.push(['Header', o.item || '', o.detail || '', o.content || '']); return; }
    if (!H[k]) return;
    var lab = (r._headerLabels || {})[k]; // keep the Sheet's own label and column
    if (lab && lab[2] === 'detail') rows.push(['Header', lab[0], H[k], '']);
    else rows.push(['Header', lab ? lab[0] : NAMES[k], lab ? lab[1] : '', H[k]]);
  });
  String(r.summary || '').split('\n').forEach(function (p) { if (p.trim()) rows.push(['Summary', '', '', p.trim()]); });
  if (r._skillsJoin) rows.push(['Skills', '', '', (r.skills || []).join(r._skillsJoin)]);
  else (r.skills || []).forEach(function (s) { rows.push(['Skills', '', '', s]); });
  (r.experience || []).forEach(function (x) {
    if (x._shape === 'role') rows.push(['Experience', 'role', x.title || '', x.meta || '']);
    else if (x._shape === 'piped') rows.push(['Experience', x.title || '', [x.org, x.meta].filter(String).join(' | '), '']);
    else rows.push(['Experience', x.title || '', x.org || '', x.meta || '']);
    (x.bullets || []).forEach(function (b) {
      if (r._bulletInDetail) rows.push(['Experience', '', 'bullet', (b.label ? b.label + ': ' : '') + (b.text || '')]);
      else rows.push(['Experience', 'bullet', b.label || '', b.text || '']);
    });
  });
  var J = r._listJoin || {};
  [['Education', 'education'], ['Certifications', 'certifications'], ['Awards', 'awards'], ['Note', 'notes']].forEach(function (p) {
    var list = r[p[1]] || [];
    var simple = list.every(function (o) { return !o.item && !o.detail; });
    if (J[p[1]] && simple) { if (list.length) rows.push([p[0], '', '', list.map(function (o) { return o.content || ''; }).filter(String).join(J[p[1]])]); }
    else list.forEach(function (o) { rows.push([p[0], o.item || '', o.detail || '', o.content || '']); });
  });
  (r.extra || []).forEach(function (row) { rows.push(row); });
  return rows;
}

function baseResume_() {
  var sh = ss_().getSheetByName(BASE_TAB);
  if (!sh) throw userErr_('The Sheet has no "Base Resume" tab.');
  var n = sh.getLastRow() - 1;
  var rows = n > 0 ? sh.getRange(2, 1, n, 4).getValues() : [];
  return parseResume_(rows);
}

function tailoredRows_() {
  var sh = tab_(TAILORED_TAB, ['Lead ID', 'Version', 'Resume JSON', 'Updated at']);
  var n = sh.getLastRow() - 1;
  return { sh: sh, rows: n > 0 ? sh.getRange(2, 1, n, 4).getValues() : [] };
}

function getResume_(leadId) {
  var out = { base: baseResume_(), index: {} };
  var t = tailoredRows_();
  t.rows.forEach(function (row) {
    var id = cell_(row[0]), v = Number(row[1]) || 0;
    if (!id) return;
    var prev = out.index[id];
    if (!prev || v >= prev.version) out.index[id] = { version: v, updated: cell_(row[3]) };
    if (leadId && id === leadId && (!out.tailored || v >= out.tailored.version)) {
      try { out.tailored = { version: v, updated: cell_(row[3]), resume: JSON.parse(row[2]) }; } catch (e) {}
    }
  });
  return out;
}

function cleanResume_(r) {
  if (!r || typeof r !== 'object' || !Array.isArray(r.experience)) throw userErr_('That resume could not be saved (it looks empty).');
  var s = JSON.stringify(r);
  if (s.length > 45000) throw userErr_('That resume is too long to save.');
  return JSON.parse(s);
}

function saveResume_(req) {
  var r = cleanResume_(req.resume);
  if (req.base) {
    // Only when she explicitly saves the base. The old tab is kept as a dated backup first.
    return withLock_(function () {
      var ss = ss_();
      var sh = ss.getSheetByName(BASE_TAB);
      if (!sh) throw userErr_('The Sheet has no "Base Resume" tab.');
      var stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HHmm');
      sh.copyTo(ss).setName('Base Resume backup ' + stamp).hideSheet();
      var head = sh.getRange(1, 1, 1, 4).getValues();
      var rows = resumeToRows_(r);
      sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), Math.max(sh.getLastColumn(), 4)).clearContent();
      if (rows.length) sh.getRange(2, 1, rows.length, 4).setValues(rows);
      if (!cell_(head[0][0])) sh.getRange(1, 1, 1, 4).setValues([['Section', 'Item', 'Detail', 'Content']]);
      return { base: parseResume_(rows), saved: now_() };
    });
  }
  if (!req.leadId) throw userErr_('Pick a job for this tailored copy.');
  findLead_(req.leadId);
  return withLock_(function () {
    var t = tailoredRows_();
    var v = 0;
    t.rows.forEach(function (row) { if (cell_(row[0]) === req.leadId) v = Math.max(v, Number(row[1]) || 0); });
    var updated = now_();
    t.sh.appendRow([req.leadId, v + 1, JSON.stringify(r), "'" + updated]);
    return { tailored: { version: v + 1, updated: updated, resume: r } };
  });
}

function resumeText_(r) {
  var L = [];
  var H = r.header || {};
  L.push([H.name, H.credentials].filter(String).join(', '));
  if (H.headline) L.push(H.headline);
  if (r.summary) L.push('', 'SUMMARY', r.summary);
  if ((r.skills || []).length) L.push('', 'SKILLS', r.skills.join(' · '));
  L.push('', 'EXPERIENCE');
  (r.experience || []).forEach(function (x, i) {
    L.push('[role ' + i + '] ' + [x.title, x.org, x.meta].filter(String).join(' | '));
    (x.bullets || []).forEach(function (b, j) { L.push('  [b:' + i + ':' + j + '] ' + (b.label ? b.label + ': ' : '') + b.text); });
  });
  var list = function (name, a) { if ((a || []).length) { L.push('', name); a.forEach(function (o) { L.push('- ' + [o.item, o.detail, o.content].filter(String).join(', ')); }); } };
  list('EDUCATION', r.education); list('CERTIFICATIONS', r.certifications); list('AWARDS', r.awards);
  return L.join('\n');
}

/* ---------- Claude ---------- */

function claude_(o) {
  var body = {
    model: MODEL,
    max_tokens: o.maxTokens || 16000,
    system: o.system,
    messages: o.messages,
    output_config: { effort: o.effort || 'medium' },
    fallbacks: 'default'
  };
  if (o.schema) body.output_config.format = { type: 'json_schema', schema: o.schema };
  if (o.tools) body.tools = o.tools;
  var res = UrlFetchApp.fetch(API_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'x-api-key': prop_('ANTHROPIC_API_KEY'),
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01'
    },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  var data;
  try { data = JSON.parse(res.getContentText()); } catch (e) { data = {}; }
  if (code === 401 || code === 403) throw userErr_('The AI key was refused. Jordan needs to check ANTHROPIC_API_KEY.');
  if (code === 429 || code === 529) throw userErr_('The AI is busy right now. Try again in a minute.');
  if (code >= 400) { console.error(res.getContentText()); throw userErr_('The AI request failed (' + code + '). Try again in a minute.'); }
  if (data.stop_reason === 'refusal') throw userErr_('The AI declined this one. Try rewording or ask Jordan.');
  return data;
}

function textOf_(data) {
  return (data.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
}

function claudeJson_(o) {
  var data = claude_(o);
  if (data.stop_reason === 'max_tokens') throw userErr_('The AI answer ran long and got cut off. Try again.');
  try { return JSON.parse(textOf_(data)); } catch (e) { throw userErr_('The AI answer came back garbled. Try again.'); }
}

/* Who she is comes from her resume in the Sheet, and what she wants from SEARCH_GOAL, so no personal
   details live in this public file. */
function rules_() {
  var H = {};
  try { H = baseResume_().header || {}; } catch (e) {}
  var who = [H.name, H.credentials].filter(String).join(', ') || 'the job seeker';
  var goal = prop_('SEARCH_GOAL') || 'an HR, people operations or training/L&D role near home';
  return 'You are helping ' + who + (H.location ? ' (based in ' + H.location + ')' : '') + ' with a job search. Her background is in the resume you are given. ' +
    'She wants ' + goal + '.\n' +
    'Rules: use only facts that appear in her resume or the job details given. Never invent experience, employers, titles, dates, numbers, ' +
    'certifications or results. If something the job wants is missing from her background, name it as a gap and suggest an honest way to address it. ' +
    'Write plainly and warmly, without hype.\n' +
    'Voice: she reads everything you write in her own portal, so talk to her directly. Use "you" and "your" ("your AGM role", "you have not shown payroll work"). ' +
    'Never call her "she", "her", "the candidate" or use her name in notes, reads, tips or reasons. Anything she will send or paste as her own ' +
    '(emails, cover-letter angles) is written in her voice with "I" and "my". Resume lines keep normal resume style.';
}

/* Posting text, when the page lets us read it. */
function fetchPosting_(url) {
  if (!url) return { ok: false, why: 'no link' };
  try {
    var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; job-portal)' } });
    if (res.getResponseCode() !== 200) return { ok: false, why: 'the page answered ' + res.getResponseCode() };
    var html = res.getContentText();
    var emails = (html.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []).filter(function (e) { return !/\.(png|jpg|gif|svg|webp)$/i.test(e) && !/example\.|sentry|wixpress|noreply|no-reply/i.test(e); });
    var text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
    if (text.length < 600 || /captcha|are you a robot|enable javascript|access denied/i.test(text.slice(0, 2000))) return { ok: false, why: 'the job board blocked the read', emails: uniq_(emails) };
    return { ok: true, text: text.slice(0, 15000), emails: uniq_(emails) };
  } catch (e) {
    return { ok: false, why: 'the page could not be reached' };
  }
}

function uniq_(a) { var s = {}; return a.filter(function (x) { x = x.toLowerCase(); if (s[x]) return false; s[x] = 1; return true; }); }

function leadText_(l) {
  return ['Role: ' + l.role, 'Company: ' + l.company, 'Fit (from the nightly agent): ' + l.fit, 'Pay: ' + (l.pay || 'not listed'), 'Location: ' + l.location,
    'What the role is: ' + l.what, 'How it could work for her: ' + l.how, 'Agent notes: ' + l.notes, 'Posting link: ' + l.link, 'Date found: ' + l.dateFound].join('\n');
}

/* Small cache tabs keyed by lead id: AI Reads, Contacts. */
function cached_(name, id) {
  var sh = tab_(name, ['Lead ID', 'Updated at', 'JSON']);
  var n = sh.getLastRow() - 1;
  if (n < 1) return null;
  var rows = sh.getRange(2, 1, n, 3).getValues();
  for (var i = rows.length - 1; i >= 0; i--) {
    if (cell_(rows[i][0]) === id) { try { return JSON.parse(rows[i][2]); } catch (e) { return null; } }
  }
  return null;
}

function putCache_(name, id, obj) {
  withLock_(function () {
    var sh = tab_(name, ['Lead ID', 'Updated at', 'JSON']);
    var n = sh.getLastRow() - 1;
    var rows = n > 0 ? sh.getRange(2, 1, n, 1).getValues() : [];
    var at = 0;
    for (var i = 0; i < rows.length; i++) if (cell_(rows[i][0]) === id) { at = i + 2; break; }
    var vals = [[id, "'" + now_(), JSON.stringify(obj)]];
    if (at) sh.getRange(at, 1, 1, 3).setValues(vals); else sh.getRange(sh.getLastRow() + 1, 1, 1, 3).setValues(vals);
  });
}

var READ_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['fit_score', 'verdict', 'lead_with', 'gaps', 'resume_tweaks', 'outreach_angle', 'interview_questions', 'next_steps', 'caveats'],
  properties: {
    fit_score: { type: 'integer', description: '1 to 10' },
    verdict: { type: 'string', description: 'One line.' },
    lead_with: { type: 'array', items: { type: 'string' }, description: '3 to 5 things from her background that matter most here.' },
    gaps: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['gap', 'how_to_address'], properties: { gap: { type: 'string' }, how_to_address: { type: 'string' } } } },
    resume_tweaks: { type: 'array', items: { type: 'string' } },
    outreach_angle: { type: 'string', description: '3-4 sentences she can adapt for a cover letter or note.' },
    interview_questions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['question', 'story'], properties: { question: { type: 'string' }, story: { type: 'string', description: 'Which of her real experiences answers it.' } } } },
    next_steps: {
      type: 'object', additionalProperties: false, required: ['posting_check', 'who_to_contact', 'decision', 'why'],
      properties: {
        posting_check: { type: 'string' },
        who_to_contact: { type: 'string' },
        decision: { type: 'string', enum: ['Apply now', 'Check first, then apply', 'Skip'] },
        why: { type: 'string' }
      }
    },
    caveats: { type: 'array', items: { type: 'string' }, description: 'Missing pay, unreadable posting, stale post, and so on.' }
  }
};

function aiRead_(id, refresh) {
  if (!refresh) { var hit = cached_(READS_TAB, id); if (hit && hit.voice === 'you') return { read: hit, cached: true, aiLeft: aiLeft_() }; }
  var lead = findLead_(id);
  spendAi_();
  var base = baseResume_();
  var post = fetchPosting_(lead.link);
  var user = 'JOB (from her tracking sheet):\n' + leadText_(lead) + '\n\n' +
    (post.ok ? 'POSTING PAGE TEXT (fetched just now):\n' + post.text : 'The posting page could not be read (' + post.why + '). Say so in caveats and work from the sheet details.') +
    '\n\nHER RESUME:\n' + resumeText_(base) +
    '\n\nGive her a straight read on this job: fit score 1-10 with a one-line verdict, what to lead with, gaps and risks with honest ways to address each, ' +
    'resume tweaks for this job, a 3-4 sentence outreach angle, likely interview questions with the story from her resume that answers each, ' +
    'and next steps (check the posting is still open, who to contact: the agency recruiter for agency posts, and whether to apply now or skip). ' +
    'Add a caveat when the posting could not be read, or pay or details are missing.\n' +
    'She reads this on her phone, so be brief: the verdict under 20 words; every list item under 15 words; at most 3 items in lead_with, ' +
    'gaps and resume_tweaks; at most 2 caveats; 5 interview questions with a one-sentence story each; next-step fields one short sentence each.';
  var read = claudeJson_({ system: rules_(), messages: [{ role: 'user', content: user }], schema: READ_SCHEMA, effort: 'medium' });
  read.fetched = !!post.ok;
  read.generated = now_();
  read.voice = 'you';
  putCache_(READS_TAB, id, read);
  return { read: read, cached: false, aiLeft: aiLeft_() };
}

var TAILOR_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['suggestions', 'gaps'],
  properties: {
    suggestions: {
      type: 'array', items: {
        type: 'object', additionalProperties: false, required: ['section', 'target', 'before', 'after', 'why'],
        properties: {
          section: { type: 'string', enum: ['summary', 'skills', 'bullet', 'headline'] },
          target: { type: 'string', description: 'summary, skills, headline, or a bullet id like b:0:2' },
          before: { type: 'string' },
          after: { type: 'string' },
          why: { type: 'string' }
        }
      }
    },
    gaps: { type: 'array', items: { type: 'string' } }
  }
};

function aiTailor_(id, resume) {
  var lead = findLead_(id);
  var r = resume ? cleanResume_(resume) : baseResume_();
  spendAi_();
  var user = 'JOB:\n' + leadText_(lead) + '\n\nHER CURRENT RESUME FOR THIS JOB (ids in brackets):\n' + resumeText_(r) +
    '\n\nSuggest edits that make this resume land for this job. Allowed: rephrase, reorder, and emphasize what is already there; trim weak lines. ' +
    'Not allowed: new facts, numbers, employers, titles, dates, tools or certifications. Each suggestion edits one thing:\n' +
    '- section "summary", target "summary": before = the whole current summary, after = the new summary.\n' +
    '- section "headline", target "headline": the banner line under her name.\n' +
    '- section "skills", target "skills": before and after are the full skills list joined with " · ", after only reordered (or with a skill dropped).\n' +
    '- section "bullet", target the bullet id like "b:0:2": before = that bullet exactly as shown (with its "Label: " if it has one), after = the rewrite in the same "Label: text" form.\n' +
    'Give 4 to 10 suggestions, the most valuable first, each with a one-line why tied to the job. Put anything the job wants that she lacks in gaps.';
  var out = claudeJson_({ system: rules_(), messages: [{ role: 'user', content: user }], schema: TAILOR_SCHEMA, effort: 'medium' });
  return { suggestions: out.suggestions || [], gaps: out.gaps || [], aiLeft: aiLeft_() };
}

var OUTREACH_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['subject', 'body', 'tips'],
  properties: { subject: { type: 'string' }, body: { type: 'string' }, tips: { type: 'array', items: { type: 'string' } } }
};

function aiOutreach_(id, contact, kind, note) {
  var lead = findLead_(id);
  spendAi_();
  var base = baseResume_();
  var H = base.header || {};
  var kinds = {
    recruiter: 'a short first note to the recruiter (for agency posts: the agency recruiter, and ask which client it is)',
    hiring_manager: 'a short first note to the hiring manager or HR leader at the company',
    follow_up: 'a polite follow-up on an application she already sent, a week or more ago',
    thank_you: 'a thank-you note after an interview',
    referral: 'a note to someone at the company asking for a quick chat or a referral'
  };
  var user = 'JOB:\n' + leadText_(lead) + '\n\nTO: ' + [contact.name, contact.title, contact.org].filter(String).join(', ') +
    '\nKIND: ' + (kinds[kind] || kinds.recruiter) + (note ? '\nHER NOTE: ' + String(note).slice(0, 1000) : '') +
    '\n\nHER RESUME:\n' + resumeText_(base) +
    '\n\nWrite the email: a specific subject line, and a body of 90-160 words in plain text. Open with why this role, give one or two concrete proof points from her resume, ' +
    'and end with a clear, easy ask. Greet the person by first name when known, otherwise "Hello". Sign off with:\n' +
    [H.name, H.phone, H.linkedin].filter(String).join('\n') + '\nAdd up to three short tips (for example what to attach or when to follow up).';
  var out = claudeJson_({ system: rules_(), messages: [{ role: 'user', content: user }], schema: OUTREACH_SCHEMA, effort: 'low', maxTokens: 6000 });
  out.aiLeft = aiLeft_();
  return out;
}

/* ---------- Finding the person who is hiring ---------- */

function findContacts_(id, refresh) {
  if (!refresh) { var hit = cached_(CONTACTS_TAB, id); if (hit) return { contacts: hit, cached: true, aiLeft: aiLeft_() }; }
  var lead = findLead_(id);
  spendAi_();
  var post = fetchPosting_(lead.link);
  var system = rules_() + '\nNow you are researching who to contact about a job. Use web search. Only report professional contact details that are ' +
    'published for work (company sites, press pages, LinkedIn headlines, agency recruiter pages, the posting itself). Never report personal emails, ' +
    'personal phone numbers or home addresses. Never present a guessed email as found: mark it as a pattern guess.';
  var user = 'JOB:\n' + leadText_(lead) +
    (post.emails && post.emails.length ? '\nEmails that appear on the posting page: ' + post.emails.join(', ') : '') +
    '\n\nFind the people most likely to read her application: the recruiter (for an agency post, the agency recruiter who handles it), ' +
    'the talent acquisition or HR lead, and the hiring manager if you can tell. For each person: name, title, organization, a LinkedIn profile URL if you found one, ' +
    'a work email only if it is published (status "listed") or, if you found the company\'s email format, a guess in that format (status "pattern_guess"), ' +
    'otherwise status "none", and the URL where you found them. Also give the company\'s email format if you found evidence of it, and 2-4 practical tips ' +
    '(for example a general careers inbox, or to message on LinkedIn first).\n' +
    'Also give the website domain (like example.com) of the hiring company and, for an agency post, of the agency, if you can tell.\n' +
    'Do at most 5 searches. End your answer with one JSON object in a ```json block, shaped exactly like:\n' +
    '{"hiring_org":"","hiring_domain":"","is_agency":false,"agency":"","agency_domain":"","people":[{"name":"","title":"","org":"","linkedin":"","email":"","email_status":"listed|pattern_guess|none","source":"","why":""}],' +
    '"email_format":{"pattern":"","domain":"","source":""},"general_inbox":"","tips":[""]}';
  var found = webJson_(system, user, 5, 3, 'The contact search');
  found.people = (found.people || []).filter(function (p) { return p && p.name; }).map(function (p) {
    p.email = String(p.email || '').trim();
    if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(p.email)) { p.email = ''; p.email_status = 'none'; }
    if (['listed', 'pattern_guess', 'none'].indexOf(p.email_status) < 0) p.email_status = p.email ? 'pattern_guess' : 'none';
    return p;
  });
  found.posting_emails = post.emails || [];
  found.generated = now_();
  putCache_(CONTACTS_TAB, id, found);
  return { contacts: found, cached: false, aiLeft: aiLeft_() };
}

/* ---------- Apollo: the people behind the posting ----------
   People search is free. A company profile or one person's work email costs Apollo credits, capped per day
   by APOLLO_DAILY_LIMIT (default 20). Results are cached in the Apollo tab, one row per lead. */
var APOLLO_TITLES = ['talent acquisition', 'recruiter', 'recruiting', 'human resources', 'hr director', 'hr manager', 'people and culture',
  'people operations', 'chief people officer', 'learning and development', 'training director'];
var JOB_BOARDS_ = /(^|\.)(linkedin|indeed|ziprecruiter|glassdoor|monster|simplyhired|careerbuilder|crelate|lever|greenhouse|workday|myworkdayjobs|icims|jobvite|smartrecruiters|paylocity|paycomonline|adp|ultipro|bamboohr|culinaryagents|poachedjobs|harri|hcareers|edtech|chart|google)\./i;

function apollo_(method, path, params) {
  var key = prop_('APOLLO_API_KEY');
  if (!key) throw userErr_('Apollo is not set up yet (no APOLLO_API_KEY in Script Properties).');
  var q = [];
  Object.keys(params || {}).forEach(function (k) {
    var v = params[k];
    if (v === '' || v == null) return;
    if (Array.isArray(v)) v.forEach(function (x) { q.push(encodeURIComponent(k + '[]') + '=' + encodeURIComponent(x)); });
    else q.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
  });
  var opt = { method: method, muteHttpExceptions: true, headers: { 'x-api-key': key, 'Cache-Control': 'no-cache', accept: 'application/json' } };
  if (method === 'post') { opt.contentType = 'application/json'; opt.payload = '{}'; }
  var res = UrlFetchApp.fetch('https://api.apollo.io/api/v1/' + path + (q.length ? '?' + q.join('&') : ''), opt);
  var code = res.getResponseCode(), body = {};
  try { body = JSON.parse(res.getContentText()); } catch (e) {}
  if (code === 401) throw userErr_('Apollo did not accept the API key. Jordan needs to check APOLLO_API_KEY.');
  if (code === 403) throw userErr_('The Apollo key is not allowed to use this search. Jordan can enable it for the key in Apollo, or use a master key.');
  if (code === 429) throw userErr_('Apollo is busy (rate limit). Try again in a few minutes.');
  if (code === 422) throw userErr_('Apollo could not run that search.');
  if (code >= 400) throw userErr_('Apollo had a problem (' + code + '). Try again later.');
  return body;
}

function spendApollo_(n) {
  if (WARMING_) return;
  withLock_(function () {
    var props = PropertiesService.getScriptProperties();
    var key = 'APOLLO_USED_' + today_();
    var limit = Number(props.getProperty('APOLLO_DAILY_LIMIT') || 20);
    var used = Number(props.getProperty(key) || 0);
    if (used + n > limit) throw userErr_('That is all ' + limit + ' Apollo credits for today. They reset at midnight.');
    props.setProperty(key, String(used + n));
    Object.keys(props.getProperties()).forEach(function (k) { if (/^APOLLO_USED_/.test(k) && k !== key) props.deleteProperty(k); });
  });
}
function apolloLeft_() {
  var props = PropertiesService.getScriptProperties();
  return Math.max(0, Number(props.getProperty('APOLLO_DAILY_LIMIT') || 20) - Number(props.getProperty('APOLLO_USED_' + today_()) || 0));
}

function cleanDomain_(d) {
  d = String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/^@/, '').split(/[\/?#]/)[0];
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) ? d : '';
}

/* Which companies to look in: one she typed, what the contact search found, then the posting's own site. */
function apolloDomains_(lead, typed) {
  var out = [];
  var add = function (d, role) { d = cleanDomain_(d); if (d && !out.some(function (x) { return x.domain === d; })) out.push({ domain: d, role: role }); };
  add(typed, 'company');
  var ct = cached_(CONTACTS_TAB, lead.id) || {};
  add(ct.hiring_domain, 'company');
  add(ct.email_format && ct.email_format.domain, 'company');
  if (ct.is_agency) add(ct.agency_domain, 'agency');
  var host = cleanDomain_(lead.link);
  if (host && !JOB_BOARDS_.test('.' + host)) add(host.split('.').slice(-2).join('.'), /recruit|staffing|search|solutions|talent/i.test(host) ? 'agency' : 'company');
  return out.slice(0, 2);
}

/* The employer's name as Apollo would know it: "Innovative Dining Group (Katsuya, Sushi Roku, etc.)" -> "Innovative Dining Group",
   "Hospitality group (via Goodwin Recruiting)" -> "Goodwin Recruiting". Empty when the posting hides the employer. */
function sameDay_(iso) { return String(iso || '').slice(0, 10) === Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }

function companyName_(raw) {
  raw = String(raw || '');
  var via = raw.match(/\(via ([^)]+)\)/i);
  if (via) return via[1].trim();
  var n = raw.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^(a |an |the )?(chef-driven |luxury |boutique )?(hospitality|restaurant|hotel) (group|company|brand)$/i.test(n) || /unnamed|confidential/i.test(raw)) return '';
  return n;
}

function apolloByName_(name) {
  if (!name) return null;
  spendApollo_(1);
  var r = apollo_('post', 'mixed_companies/search', { q_organization_name: name, per_page: 3, page: 1 });
  var list = (r.organizations || []).concat((r.accounts || []).map(function (a) { return Object.assign({}, a, { id: a.organization_id, primary_domain: a.domain || a.primary_domain }); }));
  var o = list.filter(function (x) { return x && x.id; })[0];
  if (!o) return null;
  return { id: o.id, domain: cleanDomain_(o.primary_domain || o.website_url) || '', name: o.name || name, website: o.website_url || '', linkedin: o.linkedin_url || '',
    employees: o.estimated_num_employees || '', industry: o.industry || '', city: o.city || '', state: o.state || '', founded: o.founded_year || '', about: String(o.short_description || '').slice(0, 600) };
}

function apolloDig_(id, refresh, typed) {
  if (!refresh && !typed) {
    var hit = cached_(APOLLO_TAB, id);
    var empty = hit && !arr_(hit.people).length && !arr_(hit.orgs).some(function (o) { return !o.notFound; });
    if (hit && (!empty || (hit.v === 2 && sameDay_(hit.generated)))) return { apollo: hit, cached: true, apolloLeft: apolloLeft_() };
  }
  var lead = findLead_(id);
  var domains = apolloDomains_(lead, typed);
  var prev = cached_(APOLLO_TAB, id) || {};
  var orgs = [], people = [];
  var addPeople = function (found, org, d) {
    found.forEach(function (p) {
      if (!p || !p.id) return;
      var old = (prev.people || []).filter(function (x) { return x.id === p.id; })[0];
      people.push(old && old.revealed ? old : { id: p.id, first: p.first_name || '', last: p.last_name_obfuscated || p.last_name || '', title: p.title || '',
        org: (p.organization && p.organization.name) || org.name || d.domain, domain: d.domain, role: d.role, hasEmail: p.has_email === true || /^(yes|true)$/i.test(String(p.has_email)) });
    });
  };
  domains.forEach(function (d) {
    var org = (prev.orgs || []).filter(function (o) { return o.domain === d.domain; })[0];
    if (!org) {
      spendApollo_(1);
      var o = (apollo_('get', 'organizations/enrich', { domain: d.domain }).organization) || null;
      org = o ? { domain: d.domain, role: d.role, name: o.name || '', website: o.website_url || '', linkedin: o.linkedin_url || '', employees: o.estimated_num_employees || '',
        industry: o.industry || '', city: o.city || '', state: o.state || '', founded: o.founded_year || '', about: String(o.short_description || '').slice(0, 600) } : { domain: d.domain, role: d.role, notFound: true };
    }
    if (org.notFound) return; // a wrong guess; the name search below takes over
    orgs.push(org);
    addPeople(apollo_('post', 'mixed_people/api_search', { q_organization_domains_list: [d.domain], person_titles: APOLLO_TITLES, include_similar_titles: 'true', per_page: 12, page: 1 }).people || [], org, d);
  });
  if (!orgs.length && !typed) {
    var named = (prev.orgs || []).filter(function (o) { return o.byName; })[0] || apolloByName_(companyName_(lead.company) || (cached_(CONTACTS_TAB, id) || {}).hiring_org);
    if (named) {
      named.byName = true; named.role = 'company';
      orgs.push(named);
      var nd = { domain: named.domain, role: 'company' };
      addPeople(apollo_('post', 'mixed_people/api_search', { organization_ids: [named.id], person_titles: APOLLO_TITLES, include_similar_titles: 'true', per_page: 12, page: 1 }).people || [], named, nd);
    }
  }
  if (!orgs.length) { if (!typed) putCache_(APOLLO_TAB, id, { orgs: [], people: [], generated: now_(), v: 2 }); return { apollo: null, needDomain: true, apolloLeft: apolloLeft_() }; }
  var rank = function (p) { var t = (p.title || '').toLowerCase(); return /talent|recruit/.test(t) ? 0 : /people|human|hr\b|hr /.test(t) ? 1 : /learning|training/.test(t) ? 2 : 3; };
  people.sort(function (a, b) { return rank(a) - rank(b); });
  var out = { orgs: orgs, people: people.slice(0, 15), generated: now_(), v: 2 };
  putCache_(APOLLO_TAB, id, out);
  return { apollo: out, cached: false, apolloLeft: apolloLeft_() };
}

function apolloReveal_(id, personId) {
  if (!/^[a-f0-9]{24}$/.test(String(personId || ''))) throw userErr_('That person is not from Apollo.');
  var dig = cached_(APOLLO_TAB, id);
  var p = dig && (dig.people || []).filter(function (x) { return x.id === personId; })[0];
  if (!p) throw userErr_('Run Dig deeper first.');
  if (!p.revealed) {
    spendApollo_(1);
    var m = apollo_('post', 'people/match', { id: personId, reveal_personal_emails: 'false', reveal_phone_number: 'false' }).person || {};
    p.revealed = true;
    p.name = m.name || [m.first_name, m.last_name].filter(String).join(' ') || p.first;
    p.title = m.title || p.title;
    p.email = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(String(m.email || '')) && !/email_not_unlocked/i.test(m.email) ? m.email : '';
    p.emailStatus = p.email ? (m.email_status || 'unknown') : 'none';
    p.linkedin = m.linkedin_url || '';
    p.city = [m.city, m.state].filter(String).join(', ');
    putCache_(APOLLO_TAB, id, dig);
  }
  return { person: p, apolloLeft: apolloLeft_() };
}

function verifyEmail_(email) {
  var key = prop_('HUNTER_API_KEY');
  if (!key) throw userErr_('Email checking is not set up (no HUNTER_API_KEY).');
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(String(email || ''))) throw userErr_('That does not look like an email address.');
  var res = UrlFetchApp.fetch('https://api.hunter.io/v2/email-verifier?email=' + encodeURIComponent(email) + '&api_key=' + encodeURIComponent(key), { muteHttpExceptions: true });
  if (res.getResponseCode() === 429) throw userErr_('The email checker is busy. Try again in a minute.');
  if (res.getResponseCode() >= 400) throw userErr_('The email checker could not check that one.');
  var d = (JSON.parse(res.getContentText()).data) || {};
  return { email: email, status: d.status || 'unknown', score: d.score == null ? null : d.score };
}

/* A web-search research call that ends in one JSON object. Server tools may pause a long turn;
   resend it as is to let the search loop carry on. */
function webJson_(system, user, searches, fetches, what, effort) {
  var messages = [{ role: 'user', content: user }];
  var data;
  for (var turn = 0; turn < 3; turn++) {
    data = claude_({
      system: system, messages: messages, effort: effort || 'low', maxTokens: 12000,
      tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: searches }].concat(fetches ? [{ type: 'web_fetch_20260209', name: 'web_fetch', max_uses: fetches }] : [])
    });
    if (data.stop_reason !== 'pause_turn') break;
    messages = [messages[0], { role: 'assistant', content: data.content }];
  }
  if (data.stop_reason === 'pause_turn') throw userErr_(what + ' ran long. Try again.');
  var text = textOf_(data);
  console.log(what + ': ' + (((data.usage || {}).server_tool_use || {}).web_search_requests || 0) + ' web searches, stop ' + data.stop_reason + ', ' + text.length + ' chars of answer');
  var m = text.match(/```json\s*([\s\S]*?)```/);
  var raw = m ? m[1] : text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  try { return JSON.parse(raw); } catch (e) { throw userErr_(what + ' came back garbled. Try again.'); }
}

function url_(u) { u = String(u || '').trim(); return /^https?:\/\/\S+$/i.test(u) ? u : ''; }
function arr_(a) { return Array.isArray(a) ? a : []; }
function str_(s) { return s == null ? '' : String(s); }

/* ---------- Is the posting still up? ----------
   Every job link is opened (redirects followed by hand, so we see where it ends up) and sorted:
   open      the page loads and says nothing about being closed
   closed    404 or 410, a redirect to an error or "job not found" page or to the site's home page,
             or the page says the job expired, was filled or no longer takes applications
   search    the link is a search-results page (Indeed, LinkedIn, Glassdoor searches), not one job
   blocked   the job board refuses automated visits (Indeed, ZipRecruiter, LinkedIn often do), so we cannot tell
   Results live in the Link Checks tab (Lead ID / Updated at / JSON); a link is checked again after LINK_TTL_H hours. */
var LINK_TTL_H = 12, LINK_CLOSED_TTL_H = 72;
var LINK_UA_ = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
var SEARCH_PAGES_ = [
  /indeed\.[a-z.]+\/(q-|jobs\b|m\/jobs|cmp\/[^/]+\/jobs)/i,
  /linkedin\.com\/jobs\/(?!view\/)/i,
  /glassdoor\.[a-z.]+\/Job\/.*SRCH/i,
  /ziprecruiter\.com\/(candidate\/search|jobs-search|Jobs\/)/i,
  /simplyhired\.[a-z.]+\/search/i,
  /monster\.[a-z.]+\/jobs\/search/i,
  /jobs\.crelate\.com\/portal\/[^/?#]+\/?$/i,
  /google\.[a-z.]+\/search/i
];
var DEAD_PATH_ = /\/404\b|not-?found|jobnotfound|\/expired\b|[?&]error=/i;
var DEAD_TEXT_ = new RegExp([
  'no longer accepting applications', 'this job (has )?expired', 'job (posting )?has expired', 'job is expired',
  '(job|position|posting|requisition|role|vacancy) (is|has been) (no longer (available|open|active|accepting)|closed|filled|removed)',
  'no longer available', 'position has been filled', 'job not found', 'page not found', 'not available anymore',
  'posting has closed', 'job you(\'|&#39;|’)?re looking for', 'job you are looking for', 'could not find (the|this) (job|page)'
].join('|'), 'i');

function isSearchPage_(u) { return SEARCH_PAGES_.some(function (re) { return re.test(String(u || '')); }); }

function absUrl_(loc, base) {
  loc = String(loc || '').trim();
  if (/^https?:\/\//i.test(loc)) return loc;
  var m = String(base).match(/^(https?:)\/\/[^/]+/i);
  if (!m) return loc;
  if (loc.indexOf('//') === 0) return m[1] + loc;
  if (loc.charAt(0) === '/') return m[0] + loc;
  return String(base).replace(/[?#].*$/, '').replace(/[^/]*$/, '') + loc;
}

/* Fetch many links at once, following up to 5 redirects each. */
function fetchHops_(urls) {
  var res = urls.map(function (u) { return { url: u, code: 0, final: u, body: '' }; });
  var pending = res.map(function (_, i) { return i; });
  for (var hop = 0; hop < 6 && pending.length; hop++) {
    var reqs = pending.map(function (i) {
      return { url: res[i].final, muteHttpExceptions: true, followRedirects: false,
        headers: { 'User-Agent': LINK_UA_, 'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' } };
    });
    var out = null;
    try { out = UrlFetchApp.fetchAll(reqs); } catch (e) { out = null; } // one unreachable site fails the batch: then one by one
    var next = [];
    pending.forEach(function (i, k) {
      var r = out && out[k];
      if (!r) { try { r = UrlFetchApp.fetch(reqs[k].url, reqs[k]); } catch (e) { res[i].code = -1; return; } }
      var code = r.getResponseCode(), h = r.getAllHeaders(), loc = h.Location || h.location;
      res[i].code = code;
      if (Array.isArray(loc)) loc = loc[0];
      if (code >= 300 && code < 400 && loc) { res[i].final = absUrl_(loc, res[i].final); next.push(i); return; }
      if (code === 200) { try { res[i].body = r.getContentText().slice(0, 400000); } catch (e) {} }
    });
    pending = next;
  }
  return res;
}

function pathOf_(u) { return String(u || '').replace(/^https?:\/\/[^/]+/i, '').replace(/[?#].*$/, ''); }

function linkVerdict_(r) {
  if (isSearchPage_(r.url) || isSearchPage_(r.final)) return 'search';
  if (r.code === 404 || r.code === 410 || (r.final !== r.url && DEAD_PATH_.test(r.final))) return 'closed';
  if (r.code !== 200) return 'blocked';
  var text = r.body.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  if (DEAD_TEXT_.test(text)) return 'closed';
  // A job link that lands on the careers home page: the posting is gone.
  var from = pathOf_(r.url).split('/').filter(String), to = pathOf_(r.final).split('/').filter(String);
  if (r.final !== r.url && from.length >= 2 && /\d/.test(from.join('/')) && to.length <= 1) return 'closed';
  if (text.length < 2500 && /captcha|are you a robot|access denied|verify you are human|enable javascript/i.test(text)) return 'blocked';
  return 'open';
}

/* Check the links of these jobs that have no fresh check, and return every job's check by id. */
function linkChecks_(leads, force) {
  var map = idMap_(LINKS_TAB), now = Date.now(), todo = [];
  leads.forEach(function (l) {
    if (!l.link) return;
    var c = map[l.id], ttl = (c && c.s === 'closed' ? LINK_CLOSED_TTL_H : LINK_TTL_H) * 3600000;
    if (force || !c || c.url !== l.link || !(now - Number(c.t) < ttl)) todo.push(l);
  });
  if (todo.length) {
    var got = fetchHops_(todo.map(function (l) { return l.link; })), rows = [];
    todo.forEach(function (l, i) {
      var r = got[i];
      map[l.id] = { s: linkVerdict_(r), code: r.code, url: l.link, final: r.final !== l.link ? r.final.slice(0, 300) : '', t: Date.now() };
      rows.push([l.id, map[l.id]]);
    });
    putMany_(LINKS_TAB, rows);
  }
  var out = {};
  leads.forEach(function (l) { var c = map[l.id]; if (c && c.url === l.link) out[l.id] = { s: c.s, t: c.t }; });
  return out;
}

/* putCache_ for many ids in one write. */
function putMany_(name, pairs) {
  if (!pairs.length) return;
  withLock_(function () {
    var sh = tab_(name, ['Lead ID', 'Updated at', 'JSON']), n = sh.getLastRow() - 1;
    var rows = n > 0 ? sh.getRange(2, 1, n, 3).getValues() : [], at = {};
    rows.forEach(function (r, i) { if (cell_(r[0])) at[cell_(r[0])] = i; });
    pairs.forEach(function (p) {
      var v = [p[0], "'" + now_(), JSON.stringify(p[1])];
      if (at[p[0]] !== undefined) rows[at[p[0]]] = v; else { at[p[0]] = rows.length; rows.push(v); }
    });
    sh.getRange(2, 1, rows.length, 3).setValues(rows);
  });
}

/* ---------- Find new jobs now: the same search the nightly agent runs, on demand ---------- */

var SCAN_GAP_MIN = 20;
var LINK_RULES_ = 'Links: the link must be the posting itself, one job on one page that is still open. Never a search-results page ' +
  '(no Indeed /q- or /jobs?q= pages, no LinkedIn job-search pages, no Glassdoor search pages). Find the same job on the employer\'s own ' +
  'careers site or its applicant system (iCIMS, Workday, Greenhouse, Lever, Paylocity, UKG, ADP, Workable, BambooHR, Culinary Agents, Harri) ' +
  'and give that link. Avoid Indeed, ZipRecruiter, LinkedIn and Glassdoor job links (they block the check) and copy sites that keep old jobs up ' +
  '(Teal, FindRoles, The Ladders, OysterLink, EDTech, CareerBuilder, JobTarget, Talent.com, Jooble). Skip any job whose page says it is closed, ' +
  'expired, filled or no longer accepting applications, and anything posted more than 6 weeks ago. Every link is opened after you answer: ' +
  'a link that is dead, a search page or blocked is thrown out with its job. So: find candidates with web_search, then open each one\'s ' +
  'employer or applicant-system posting with web_fetch and keep it only if the page shows that job open now. Keep searching until you have ' +
  'at least 4 confirmed, if they exist.';
var SCAN_SCHEMA_HINT = '{"jobs":[{"role":"","company":"","fit":"Strongest fit | Training role | Stretch | Ops option","pay":"",' +
  '"location":"","what":"","how":"","link":"https://...","notes":"","under_90k":false}]}';

function jobKey_(company, role) {
  var n = function (s) { return String(s || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim(); };
  return n(company) + '|' + n(role);
}

function scanJobs_(mode) {
  var props = PropertiesService.getScriptProperties(), KEY = mode === 'other' ? 'SCAN_LAST_OTHER' : 'SCAN_LAST';
  var last = Number(props.getProperty(KEY) || 0);
  if (Date.now() - last < SCAN_GAP_MIN * 60000) {
    var wait = Math.ceil((last + SCAN_GAP_MIN * 60000 - Date.now()) / 60000);
    throw userErr_('A search just ran. Try again in ' + wait + ' minute' + (wait === 1 ? '' : 's') + '.');
  }
  props.setProperty(KEY, String(Date.now()));
  try { return scanRun_(mode); }
  catch (e) { props.deleteProperty(KEY); throw e; } // a failed search can be retried right away
}

/* What "Find other paths" looks for: roles outside HR that use the same strengths. */
var OTHER_PATHS_ = 'Look for roles OUTSIDE HR that still use her people leadership, training and hospitality operations experience: ' +
  'general manager or assistant general manager at restaurants and restaurant groups; hotel operations, front office or rooms manager; ' +
  'director or manager of service, service standards or guest experience; pre-opening or opening-team trainer; culture, onboarding or ' +
  'employee experience lead at a hospitality brand; district or area manager for restaurants, retail or entertainment (theme parks, venues, studios); ' +
  'and "people and operations" or operations support roles at growing restaurant chains. Prefer roles where much of the job is hiring, coaching ' +
  'and developing teams, training and service standards. Do NOT return HR manager, HR business partner, people and culture manager or HR director ' +
  'roles: those belong to her main search. ';

function scanRun_(mode) {
  var other = mode === 'other';
  var leads = readLeads_();
  spendAi_();
  var home = prop_('HOME_ORIGIN');
  var have = leads.map(function (l) { return '- ' + l.role + ' at ' + l.company; }).join('\n');
  var system = rules_() + '\n\nYou are searching the web for NEW job openings for her. Use web_search with at least 6 different queries, and web_fetch to confirm each posting is open ' +
    '(job boards such as LinkedIn, Indeed, ZipRecruiter, Glassdoor, Culinary Agents, BuiltIn, hospitality recruiters, and company career pages). ' +
    (other ? OTHER_PATHS_ :
    'Look for roles that match her resume and what she wants: HR manager, people and culture, HR business partner, assistant director or director of HR or people, ' +
    'training and learning and development roles, and a few hospitality operations roles as a secondary option. ') +
    'Prefer restaurant groups, hotels, multi-unit hospitality, food and beverage, retail or entertainment with hourly, multi-site teams. ' +
    'Never return fast food or quick-service restaurants (such as El Pollo Loco, Panda Express, McDonald\'s, Taco Bell or Jack in the Box), at the restaurants or their head offices. ' +
    (home ? 'Location: within a reasonable commute of ' + home + ', or remote or hybrid. ' : 'Location: near her home area, or remote or hybrid. ') +
    'Prefer newer postings, but a job posted up to 6 weeks ago is fine if its page shows it still open. Skip entry-level coordinator or generalist roles, and anything that needs 10+ years as an HR director unless it is a near fit. ' +
    'Never report a search or tool failure; try other queries instead. Only include jobs you actually found. Never invent a job, a link or a pay range.\n' +
    LINK_RULES_ + '\n' +
    'Fields: fit is exactly one of Strongest fit, Training role, Stretch, Ops option. pay is the listed range as written, or "Not listed". ' +
    'what: one or two plain sentences on what the role is. ' + (other ? 'how: one or two sentences on why this could suit you, naming the parts of your background it uses, talking to her as "you". '
      : 'how: one or two sentences on how it could work for you, talking to her as "you". ') +
    'notes: posting age and anything worth knowing, short. under_90k: true when the listed pay clearly tops out under about $90K a year.\n' +
    'End with one JSON object and nothing after it, in a ```json block, shaped like: ' + SCAN_SCHEMA_HINT + '. Up to 10 jobs. If you found nothing new, return {"jobs":[]}.';
  var user = 'Today is ' + today_() + '. These jobs are already in her list, so do not return them again:\n' + (have || '(none yet)') + '\n\nFind new openings.';
  var out = webJson_(system, user, 10, 12, 'The job search', 'medium');

  var seen = {};
  leads.forEach(function (l) { seen[jobKey_(l.company, l.role)] = 1; });
  var fits = ['Strongest fit', 'Training role', 'Stretch', 'Ops option'];
  var add = [], found = arr_(out.jobs).length, dup = 0, nolink = 0;
  arr_(out.jobs).forEach(function (j) {
    var role = str_(j.role).trim(), company = str_(j.company).trim(), link = url_(j.link);
    if (!role || !company || !link) { nolink++; return; }
    var key = jobKey_(company, role);
    if (seen[key]) { dup++; return; }
    seen[key] = 1;
    add.push({
      role: role.slice(0, 200), company: company.slice(0, 200), fit: fits.indexOf(str_(j.fit)) >= 0 ? str_(j.fit) : 'Stretch',
      pay: str_(j.pay).slice(0, 120) || 'Not listed', location: str_(j.location).slice(0, 200), what: str_(j.what).slice(0, 1000),
      how: str_(j.how).slice(0, 1000), link: link, notes: ((other ? 'Found by "Find other paths" in the portal. ' : 'Found by "Find new jobs" in the portal. ') + str_(j.notes)).slice(0, 1000),
      low: !other && j.under_90k === true
    });
  });

  // Only live postings go in: every link is opened, and closed, search-page and unverifiable links are dropped.
  var dead = 0, unchecked = 0;
  if (add.length) {
    var got = fetchHops_(add.map(function (j) { return j.link; }));
    add = add.filter(function (j, i) {
      var v = linkVerdict_(got[i]);
      if (v === 'open') return true;
      if (v === 'blocked') unchecked++; else dead++;
      console.log('Dropped (' + v + ', ' + got[i].code + '): ' + j.role + ' at ' + j.company + ' ' + j.link);
      return false;
    });
  }

  var added = withLock_(function () {
    var ss = ss_(), main = ss.getSheetByName(LEADS_TAB);
    if (!main) throw userErr_('The Sheet has no "Leads" tab.');
    var low = ss.getSheetByName(LOW_TAB), oth = ss.getSheetByName(OTHER_TAB);
    var newTab = function (name) { var t = ss.insertSheet(name); t.getRange(1, 1, 1, 12).setValues(main.getRange(1, 1, 1, 12).getValues()).setFontWeight('bold'); t.setFrozenRows(1); return t; };
    // Rows the nightly agent may have written meanwhile count as already found.
    [main, low, oth].forEach(function (sh) {
      if (!sh || sh.getLastRow() < 2) return;
      sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) { seen['@' + jobKey_(r[1], r[0])] = 1; });
    });
    var done = [];
    add.forEach(function (j) {
      if (seen['@' + jobKey_(j.company, j.role)]) return;
      var sh = main;
      if (other) { if (!oth) oth = newTab(OTHER_TAB); sh = oth; }
      else if (j.low) { if (!low) low = newTab(LOW_TAB); sh = low; }
      var lastA = sh.getRange('A:B').getValues().reduce(function (n, r, i) { return String(r[0]).trim() || String(r[1]).trim() ? i + 1 : n; }, 1);
      var row = lastA + 1;
      sh.getRange(row, 1, 1, 7).setValues([[j.role, j.company, j.fit, j.pay, j.location, j.what, j.how]]);
      sh.getRange(row, 8).setFormula('=HYPERLINK("' + j.link.replace(/"/g, '%22') + '","Open link")');
      sh.getRange(row, 9, 1, 4).setValues([['To check', j.notes, "'" + today_(), '']]);
      seen['@' + jobKey_(j.company, j.role)] = 1;
      done.push({ role: j.role, company: j.company, list: sh === low ? 'low' : sh === oth ? 'other' : 'main' });
    });
    return done;
  });
  return { added: added, found: found, dup: dup, nolink: nolink, dead: dead, unchecked: unchecked, leads: withKinds_(readLeads_()), aiLeft: aiLeft_() };
}

/* ---------- Company read: what it is, what people say about working there ---------- */

function companyRead_(id, refresh) {
  if (!refresh) { var hit = cached_(COMPANY_TAB, id); if (hit && hit.voice === 'you' && (arr_(hit.sources).length || (hit.v === 2 && sameDay_(hit.generated)))) return { company: hit, cached: true, aiLeft: aiLeft_() }; }
  var lead = findLead_(id);
  spendAi_();
  var system = rules_() + '\nNow you are researching an employer so she can decide whether to apply and prepare. Use web search. ' +
    'Every claim must come from a page you found; put that page in sources (and in the url field where there is one). If you find nothing on a point, ' +
    'say "Not found" rather than guessing. Employee reviews: report ratings and recurring themes from Glassdoor, Indeed, Comparably, Reddit or similar, ' +
    'with the site and link, and say how many reviews or how recent they are when shown. Do not quote reviews at length or name individual reviewers. ' +
    'If the posting is from a staffing agency and hides the client, research the agency, say the client is unnamed, and do not guess who it is. ' +
    'If a search returns an error or nothing useful, try a different query (the company name alone, its brands, its website). ' +
    'Never report that a tool failed; use "Not found" for any point you could not confirm. ' +
    'Be brief, she reads this on her phone: bottom_line under 25 words, overview one sentence, at most 3 pros and 3 cons of under 12 words each.';
  var brand = companyName_(lead.company);
  var user = 'JOB:\n' + leadText_(lead) + (brand ? '\nEMPLOYER NAME TO SEARCH: ' + brand : '') +
    '\n\nResearch the employer: what the company is and does, size, locations, ownership, recent news from the last 12-18 months, ' +
    'what employees say (ratings and the recurring pros and cons, especially for HR, managers and hospitality staff), any red flags ' +
    '(lawsuits, wage or labor claims, layoffs, closures, very high turnover, leadership churn), who leads HR or people if public, ' +
    'the most likely office address for this role, and 3-5 smart questions she could ask in an interview based on what you found.\n' +
    'Do at most 8 searches. End your answer with one JSON object in a ```json block, shaped exactly like:\n' +
    '{"company":"","is_agency_post":false,"agency_note":"","overview":"","size":"","locations":"","ownership":"",' +
    '"likely_office":{"address":"","confidence":"high|medium|low|unknown","source":""},' +
    '"ratings":[{"site":"","rating":"","reviews":"","url":""}],"employee_themes":{"pros":[""],"cons":[""]},' +
    '"news":[{"date":"","headline":"","url":""}],"red_flags":[{"issue":"","detail":"","url":""}],' +
    '"people_team":"","questions_to_ask":[""],"bottom_line":"","sources":[{"title":"","url":""}]}';
  var c = webJson_(system, user, 8, 0, 'The company research');
  if (!arr_(c.sources).length) c = webJson_(system, user + '\nA first attempt found nothing. Search again with simpler queries.', 8, 0, 'The company research');
  var lo = c.likely_office || {};
  var out = {
    company: str_(c.company) || lead.company,
    is_agency_post: !!c.is_agency_post,
    agency_note: str_(c.agency_note),
    overview: str_(c.overview), size: str_(c.size), locations: str_(c.locations), ownership: str_(c.ownership),
    likely_office: { address: str_(lo.address), confidence: ['high', 'medium', 'low'].indexOf(lo.confidence) >= 0 ? lo.confidence : 'unknown', source: url_(lo.source) },
    ratings: arr_(c.ratings).filter(function (x) { return x && x.site; }).map(function (x) { return { site: str_(x.site), rating: str_(x.rating), reviews: str_(x.reviews), url: url_(x.url) }; }),
    employee_themes: { pros: arr_((c.employee_themes || {}).pros).map(str_).filter(String), cons: arr_((c.employee_themes || {}).cons).map(str_).filter(String) },
    news: arr_(c.news).filter(function (x) { return x && x.headline; }).map(function (x) { return { date: str_(x.date), headline: str_(x.headline), url: url_(x.url) }; }),
    red_flags: arr_(c.red_flags).filter(function (x) { return x && x.issue; }).map(function (x) { return { issue: str_(x.issue), detail: str_(x.detail), url: url_(x.url) }; }),
    people_team: str_(c.people_team),
    questions_to_ask: arr_(c.questions_to_ask).map(str_).filter(String),
    bottom_line: str_(c.bottom_line),
    sources: arr_(c.sources).map(function (x) { return { title: str_(x && x.title), url: url_(x && x.url) }; }).filter(function (x) { return x.url; }),
    generated: now_(), v: 2, voice: 'you'
  };
  putCache_(COMPANY_TAB, id, out);
  return { company: out, cached: false, aiLeft: aiLeft_() };
}

/* ---------- Commute from home (HOME_ORIGIN), with Apps Script's built-in Maps service ---------- */

// Next weekday at the given Pacific hour and minute, as a Date.
function nextWeekday_(h, m) {
  var d = new Date();
  for (var i = 1; i <= 7; i++) {
    var c = new Date(d.getTime() + i * 86400000);
    var dow = Number(Utilities.formatDate(c, TZ, 'u')); // 1 = Monday ... 7 = Sunday
    if (dow <= 5) {
      var day = Utilities.formatDate(c, TZ, 'yyyy-MM-dd');
      var off = Utilities.formatDate(c, TZ, 'XXX'); // e.g. -08:00
      return new Date(day + 'T' + ('0' + h).slice(-2) + ':' + ('0' + m).slice(-2) + ':00' + off);
    }
  }
  return d;
}

/* Optional Google Maps Platform key (Script Property MAPS_API_KEY, restricted to the Routes API and
   Places API (New)). Used server-side only; Alyssa's browser never sees it. Without it, the built-in
   Apps Script Maps service does the routing. */
function mapsKey_() { return prop_('MAPS_API_KEY'); }

function routesLeg_(from, to, mode, depart) {
  var transit = mode === Maps.DirectionFinder.Mode.TRANSIT;
  var body = { origin: { address: from }, destination: { address: to }, travelMode: transit ? 'TRANSIT' : 'DRIVE', units: 'IMPERIAL' };
  if (depart) body.departureTime = depart.toISOString();
  if (!transit) { body.routingPreference = 'TRAFFIC_AWARE_OPTIMAL'; body.trafficModel = 'BEST_GUESS'; }
  var res = UrlFetchApp.fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true, payload: JSON.stringify(body),
    headers: { 'X-Goog-Api-Key': mapsKey_(), 'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.description,routes.legs.endLocation' }
  });
  if (res.getResponseCode() !== 200) { console.warn('Routes API ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300)); return undefined; }
  var r = (JSON.parse(res.getContentText()).routes || [])[0];
  if (!r) return null;
  return {
    minutes: Math.round(parseInt(String(r.duration || '0'), 10) / 60),
    miles: Math.round((r.distanceMeters || 0) / 160.934) / 10,
    summary: r.description ? 'via ' + r.description : '',
    polyline: r.polyline && r.polyline.encodedPolyline,
    endAddress: ''
  };
}

/* Finds a named employer's address with Places API (New). Returns null when not confident. */
function placesFind_(lead) {
  if (!mapsKey_()) return null;
  if (/agency|unnamed|confidential|\bvia\b|group \(|hospitality group/i.test(lead.company)) return null;
  var name = String(lead.company).replace(/\([^)]*\)/g, ' ').trim();
  var city = String(lead.location || '').replace(/\([^)]*\)/g, ' ').trim();
  try {
    var res = UrlFetchApp.fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ textQuery: name + (city ? ', ' + city : '') + ', CA', maxResultCount: 1 }),
      headers: { 'X-Goog-Api-Key': mapsKey_(), 'X-Goog-FieldMask': 'places.formattedAddress,places.displayName,places.googleMapsUri,places.rating,places.userRatingCount' }
    });
    if (res.getResponseCode() !== 200) { console.warn('Places API ' + res.getResponseCode()); return null; }
    var p = (JSON.parse(res.getContentText()).places || [])[0];
    if (!p || !p.formattedAddress) return null;
    return { address: p.formattedAddress, name: p.displayName && p.displayName.text || name, mapsUrl: p.googleMapsUri || '', rating: p.rating || null, ratings: p.userRatingCount || 0 };
  } catch (e) { return null; }
}

function leg_(from, to, mode, depart) {
  if (mapsKey_()) {
    try { var viaRoutes = routesLeg_(from, to, mode, depart); if (viaRoutes !== undefined) return viaRoutes; } catch (e) { console.warn(e); }
  }
  try {
    var f = Maps.newDirectionFinder().setOrigin(from).setDestination(to).setMode(mode);
    if (depart) f.setDepart(depart);
    var r = f.getDirections();
    if (!r || !r.routes || !r.routes.length) return null;
    var leg = r.routes[0].legs[0];
    return {
      minutes: Math.round(((leg.duration_in_traffic || leg.duration).value) / 60),
      miles: Math.round(leg.distance.value / 160.934) / 10,
      summary: r.routes[0].summary || '',
      polyline: r.routes[0].overview_polyline && r.routes[0].overview_polyline.points,
      endAddress: leg.end_address
    };
  } catch (e) { return null; }
}

function placeOf_(lead) {
  var c = cached_(COMPANY_TAB, lead.id);
  var lo = c && c.likely_office;
  if (lo && lo.address && (lo.confidence === 'high' || lo.confidence === 'medium')) return { dest: lo.address, source: 'office address from the company read (' + lo.confidence + ' confidence)' };
  var loc = String(lead.location || '').replace(/\([^)]*\)/g, ' ').replace(/\b(on-?site|hybrid|remote|flexible)\b/gi, ' ').replace(/\s+/g, ' ').replace(/[,\s]+$/, '').trim();
  if (!loc) return null;
  if (!/\bCA\b|California/i.test(loc)) loc += ', CA';
  return { dest: loc, source: 'city in the listing (no street address yet; run the company read to sharpen it)' };
}

function commute_(id, refresh) {
  var lead = findLead_(id);
  var home = prop_('HOME_ORIGIN');
  if (!home) throw userErr_('Commutes are not set up yet (no HOME_ORIGIN in Script Properties).');
  if (/\bremote\b/i.test(lead.location) && !/on-?site|hybrid/i.test(lead.location)) return { commute: { remote: true } };
  var c = refresh ? null : cached_(COMMUTE_TAB, id);
  var place = placeOf_(lead);
  if (!place) throw userErr_('This listing has no location to map.');
  var gp = null;
  if (/^city in the listing/.test(place.source) && mapsKey_()) {
    gp = (c && c.place && !refresh) ? c.place : placesFind_(lead);
    if (gp) place = { dest: gp.address, source: 'Google Places match for "' + gp.name + '" (check it is the right location)' };
  }
  // Three drives on the next weekday, with traffic: leave home at 8 AM, and leave work at 4 PM or 6 PM.
  if (!c || c.dest !== place.dest || c.v !== 3) {
    var am = leg_(home, place.dest, Maps.DirectionFinder.Mode.DRIVING, nextWeekday_(8, 0));
    if (!am) throw userErr_('Google Maps could not find a route to "' + place.dest + '".');
    var pm4 = leg_(place.dest, home, Maps.DirectionFinder.Mode.DRIVING, nextWeekday_(16, 0));
    var pm6 = leg_(place.dest, home, Maps.DirectionFinder.Mode.DRIVING, nextWeekday_(18, 0));
    c = {
      v: 3,
      dest: place.dest, destLabel: am.endAddress || place.dest, destSource: place.source,
      miles: am.miles, route: am.summary,
      // leave = minutes after midnight; min = drive minutes in traffic
      legs: [{ dir: 'there', leave: 8 * 60, min: am.minutes }].concat(pm4 ? [{ dir: 'home', leave: 16 * 60, min: pm4.minutes }] : [], pm6 ? [{ dir: 'home', leave: 18 * 60, min: pm6.minutes }] : []),
      driveAm: am.minutes, drivePm: pm4 ? pm4.minutes : pm6 ? pm6.minutes : null,
      polyline: am.polyline || '',
      place: gp,
      engine: mapsKey_() ? 'Google Maps Platform (Routes API)' : 'Google Maps',
      generated: now_()
    };
    putCache_(COMMUTE_TAB, id, c);
  }
  var out = JSON.parse(JSON.stringify(c));
  out.homeLabel = String(home).split(',')[0];
  out.directions = 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(home) + '&destination=' + encodeURIComponent(c.destLabel) + '&travelmode=driving';
  try {
    var map = Maps.newStaticMap().setSize(640, 360).setMapType(Maps.StaticMap.Type.ROADMAP)
      .setMarkerStyle(Maps.StaticMap.MarkerSize.MID, '0x5F8D8B', 'H').addMarker(home)
      .setMarkerStyle(Maps.StaticMap.MarkerSize.MID, '0xC0503E', 'J').addMarker(c.destLabel);
    if (c.polyline) map.setPathStyle(5, '0x12343FCC', null).addPath(c.polyline);
    out.map = 'data:image/png;base64,' + Utilities.base64Encode(map.getBlob().getBytes());
  } catch (e) { out.map = ''; }
  return { commute: out };
}

/* ---------- Outreach log and the Gmail hand-off ---------- */

function logOutreach_(r) {
  if (!r.id) throw userErr_('Which job was this for?');
  var sh = tab_(OUTREACH_TAB, ['Lead ID', 'Date', 'To', 'Subject', 'Kind', 'Via']);
  sh.appendRow([r.id, "'" + now_(), String(r.to || '').slice(0, 300), String(r.subject || '').slice(0, 300), String(r.kind || ''), String(r.via || '')]);
  return { items: listOutreach_(r.id) };
}

function listOutreach_(id) {
  var sh = tab_(OUTREACH_TAB, ['Lead ID', 'Date', 'To', 'Subject', 'Kind', 'Via']);
  var n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, 6).getValues().filter(function (row) { return !id || cell_(row[0]) === id; })
    .map(function (row) { return { id: cell_(row[0]), date: cell_(row[1]), to: cell_(row[2]), subject: cell_(row[3]), kind: cell_(row[4]), via: cell_(row[5]) }; });
}

/* The page stashes a draft here for 15 minutes; the drafter (running as Alyssa, in her Gmail)
   takes it once by its random id and saves it to her Drafts. */
function stashDraft_(r) {
  var d = { to: String(r.to || '').slice(0, 500), subject: String(r.subject || '').slice(0, 500), body: String(r.body || '').slice(0, 20000) };
  if (!d.subject && !d.body) throw userErr_('There is nothing to save yet.');
  var key = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  CacheService.getScriptCache().put('draft_' + key, JSON.stringify(d), 900);
  return { draftId: key };
}

function takeDraft_(id) {
  if (!/^[a-f0-9]{64}$/.test(String(id || ''))) return { ok: false, error: 'That draft link is not valid.' };
  var cache = CacheService.getScriptCache();
  var d = cache.get('draft_' + id);
  if (!d) return { ok: false, error: 'That draft expired. Go back to the portal and press "Save to Gmail drafts" again.' };
  cache.remove('draft_' + id);
  return { ok: true, draft: JSON.parse(d) };
}

/* Run once from the editor to check the setup (it logs counts, never the values). */
/* ---------- Pre-research: every lead researched ahead of time, so the portal opens instantly ----------
   warmAll() skips anything already saved and stops before Apps Script's 6-minute limit; run it from
   the editor again until the log says nothing is left.
   A step that fails is not retried until the next day. */
/* A recruiter's post: "Hospitality group (via Goodwin Recruiting)" or "Madison Collective (agency; client unnamed)".
   The portal's coInfo() in app.js uses the same test. */
function isAgency_(company) {
  var c = String(company || ''), m = c.match(/\(([^)]*)\)\s*$/), note = m ? m[1] : '', main = m ? c.slice(0, m.index) : c;
  return /^\s*via\s/i.test(note) || /\bagency\b|recruit|staffing|search firm/i.test(note) || /recruit|staffing/i.test(main);
}

/* What kind of business each employer is ("Restaurant group", "Luxury hotel brand"), shown next to its name.
   One short AI call (no web search) labels every company that has no label yet; labels live in the Company Kinds tab. */
function kindKey_(c) { return String(c || '').toLowerCase().replace(/\s+/g, ' ').trim(); }

function kindsMap_() {
  var sh = tab_(KINDS_TAB, ['Company', 'Updated at', 'Kind']), n = sh.getLastRow() - 1, map = {};
  if (n > 0) sh.getRange(2, 1, n, 3).getValues().forEach(function (r) { if (cell_(r[0]) && cell_(r[2])) map[kindKey_(r[0])] = cell_(r[2]); });
  return map;
}

/* What the page gets: removed jobs left out, plus each company's label and a pay estimate where pay is not listed. */
function withKinds_(leads) {
  var map = {}, est = {}, gone = {}, cm = {}, lk = {};
  try { map = kindsMap_(); } catch (e) {}
  try { cm = idMap_(COMMUTE_TAB); } catch (e) {}
  try { est = idMap_(PAYEST_TAB); } catch (e) {}
  try { gone = removedIds_(); } catch (e) {}
  try { lk = idMap_(LINKS_TAB); } catch (e) {}
  return leads.filter(function (l) { return !gone[l.id] && !deadLink_(lk[l.id], l); }).map(function (l) {
    var c = lk[l.id];
    l.linkCheck = c && c.url === l.link ? c.s : '';
    l.kind = map[kindKey_(l.company)] || '';
    l.payEst = noPay_(l.pay) && est[l.id] ? est[l.id] : null;
    l.drive = avgDrive_(cm[l.id]);
    return l;
  });
}

/* One number for the job cards: the 8 AM drive there averaged with the drive home (the 4 PM and 6 PM legs averaged). */
function avgDrive_(c) {
  if (!c) return null;
  if (c.remote) return 'remote';
  var legs = arr_(c.legs), there = null, home = [];
  legs.forEach(function (g) { if (g && g.min > 0) { if (g.dir === 'there') there = g.min; else if (g.dir === 'home') home.push(g.min); } });
  if (there === null && c.driveAm > 0) there = c.driveAm;
  var back = home.length ? home.reduce(function (a, b) { return a + b; }, 0) / home.length : (c.drivePm > 0 ? c.drivePm : null);
  if (there === null && back === null) return null;
  if (there === null) return Math.round(back);
  if (back === null) return Math.round(there);
  return Math.round((there + back) / 2);
}

function idMap_(name) {
  var sh = tab_(name, ['Lead ID', 'Updated at', 'JSON']), n = sh.getLastRow() - 1, map = {};
  if (n > 0) sh.getRange(2, 1, n, 3).getValues().forEach(function (r) { try { if (cell_(r[0])) map[cell_(r[0])] = JSON.parse(r[2]); } catch (e) {} });
  return map;
}

/* Jobs she deleted. Their Sheet rows stay as the nightly agent wrote them (and keep the search from
   finding them again); the portal just never shows them. */
function removedIds_() {
  var sh = tab_(REMOVED_TAB, ['Lead ID', 'Removed at', 'Role', 'Company']), n = sh.getLastRow() - 1, map = {};
  if (n > 0) sh.getRange(2, 1, n, 1).getValues().forEach(function (r) { if (cell_(r[0])) map[cell_(r[0])] = 1; });
  return map;
}

function notRemoved_() { var gone = removedIds_(); return readLeads_().filter(function (l) { return !gone[l.id]; }); }

/* A job whose posting closed, or whose only link is a search page, is off her lists (the Sheet row stays).
   If a later check finds the link open again, the job comes back. */
function deadLink_(c, l) { return !!(c && c.url === l.link && (c.s === 'closed' || c.s === 'search')); }

function visibleLeads_() {
  var gone = removedIds_(), lk = {};
  try { lk = idMap_(LINKS_TAB); } catch (e) {}
  return readLeads_().filter(function (l) { return !gone[l.id] && !deadLink_(lk[l.id], l); });
}

function removeLead_(id, undo) {
  id = String(id || '');
  if (!id) throw userErr_('Which job? Reload the page and try again.');
  var lead = readLeads_().filter(function (l) { return l.id === id; })[0];
  withLock_(function () {
    var sh = tab_(REMOVED_TAB, ['Lead ID', 'Removed at', 'Role', 'Company']), n = sh.getLastRow() - 1;
    var ids = n > 0 ? sh.getRange(2, 1, n, 1).getValues() : [];
    for (var i = ids.length - 1; i >= 0; i--) if (cell_(ids[i][0]) === id) { if (!undo) return; sh.deleteRow(i + 2); }
    if (!undo) sh.getRange(sh.getLastRow() + 1, 1, 1, 4).setValues([[id, "'" + now_(), "'" + (lead ? lead.role : ''), "'" + (lead ? lead.company : '')]]);
  });
  return { removed: !undo };
}

function noPay_(p) { return !String(p || '').trim() || /^\s*(pay\s+)?not\s+(listed|posted|stated|given)\.?\s*$/i.test(String(p)); }

/* A rough pay range for jobs that list none, from the role, employer and city (the AI's general knowledge,
   no web search). One AI call covers every job still missing one; saved in the Pay Estimates tab. */
function payEstimates_() {
  var est = idMap_(PAYEST_TAB), todo = visibleLeads_().filter(function (l) { return noPay_(l.pay) && !est[l.id]; });
  if (!todo.length) return est;
  spendAi_();
  var out = claudeJson_({
    system: 'You estimate typical annual base pay in US dollars for job postings that list no pay. Use the role title, the employer, ' +
      'the kind of employer and the city, and what similar roles usually pay there in 2026. Give a realistic range, not a hopeful one, ' +
      'with low and high as whole dollars a year (low under high, about 10-25% apart). basis is one short plain sentence on what the range ' +
      'is based on, for example "Typical for HR managers at full-service hotels in Los Angeles." Never claim the employer published it.',
    messages: [{ role: 'user', content: 'Jobs, one per line as id | role | employer | location:\n' +
      todo.map(function (l) { return [l.id, l.role, l.company, l.location].join(' | '); }).join('\n') }],
    schema: { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['id', 'low', 'high', 'basis'],
      properties: { id: { type: 'string' }, low: { type: 'number' }, high: { type: 'number' }, basis: { type: 'string' } } } } } },
    maxTokens: 3000, effort: 'low'
  });
  var want = {}; todo.forEach(function (l) { want[l.id] = 1; });
  (out.items || []).forEach(function (it) {
    var lo = Math.round(Number(it.low) / 1000) * 1000, hi = Math.round(Number(it.high) / 1000) * 1000;
    if (!want[it.id] || !(lo >= 20000) || !(hi >= lo) || hi > 1000000) return;
    est[it.id] = { low: lo, high: hi, basis: String(it.basis || '').slice(0, 200), generated: now_() };
    putCache_(PAYEST_TAB, it.id, est[it.id]);
  });
  return est;
}

function companyKinds_() {
  var map = kindsMap_(), seen = {}, todo = [];
  visibleLeads_().forEach(function (l) {
    var k = kindKey_(l.company);
    if (!k || map[k] || seen[k] || isAgency_(l.company)) return;
    seen[k] = 1; todo.push(String(l.company));
  });
  if (!todo.length) return map;
  spendAi_();
  var out = claudeJson_({
    system: 'You label employers for a job seeker in hospitality HR. For each employer, say what kind of business it is in 1 to 4 plain words, ' +
      'such as "Restaurant group", "Fast-casual restaurant chain", "Luxury hotel brand", "Hotel", "Hotel management company", "Food service company". ' +
      'Text in parentheses is a note about the employer (its operator, its brands or its area); label the employer itself. ' +
      'Use what you know. If you do not recognize the name, give your best plain guess from the name. Sentence case, no period.',
    messages: [{ role: 'user', content: 'Employers, one per line:\n' + todo.join('\n') }],
    schema: { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['company', 'kind'], properties: { company: { type: 'string' }, kind: { type: 'string' } } } } } },
    maxTokens: 2000, effort: 'low'
  });
  var rows = [];
  (out.items || []).forEach(function (it) {
    var k = kindKey_(it.company), kind = String(it.kind || '').replace(/\.$/, '').trim().slice(0, 40);
    if (!seen[k] || !kind || map[k]) return;
    map[k] = kind; rows.push(["'" + it.company, "'" + now_(), "'" + kind]);
  });
  if (rows.length) withLock_(function () { var sh = tab_(KINDS_TAB, ['Company', 'Updated at', 'Kind']); sh.getRange(sh.getLastRow() + 1, 1, rows.length, 3).setValues(rows); });
  return map;
}

function warmAll() {
  var start = Date.now(), done = [], left = 0;
  var props = PropertiesService.getScriptProperties();
  var failKey = 'WARM_FAILED_' + today_();
  var failed = JSON.parse(props.getProperty(failKey) || '{}');
  Object.keys(props.getProperties()).forEach(function (k) { if (/^WARM_FAILED_/.test(k) && k !== failKey) props.deleteProperty(k); });
  var steps = [
    // Agency posts: the recruiter is the contact, so the contact search and Apollo are skipped.
    ['contacts', function (id, lead) { return isAgency_(lead.company) || !!cached_(CONTACTS_TAB, id); }, function (id) { findContacts_(id, false); }],
    ['apollo', function (id, lead) { var h = cached_(APOLLO_TAB, id); return isAgency_(lead.company) || !prop_('APOLLO_API_KEY') || !!(h && (h.v === 2 || arr_(h.people).length)); }, function (id) { apolloDig_(id, false, ''); }],
    ['read', function (id) { var h = cached_(READS_TAB, id); return !!(h && h.voice === 'you'); }, function (id) { aiRead_(id, false); }],
    ['company', function (id) { var h = cached_(COMPANY_TAB, id); return !!(h && h.voice === 'you'); }, function (id) { companyRead_(id, false); }],
    ['commute', function (id) { var h = cached_(COMMUTE_TAB, id); return !!(h && (h.v === 3 || h.remote)); }, function (id) { commute_(id, false); }]
  ];
  WARMING_ = true;
  try {
    try { companyKinds_(); } catch (e) { console.warn('Company kinds failed: ' + (e && e.message)); }
    try { payEstimates_(); } catch (e) { console.warn('Pay estimates failed: ' + (e && e.message)); }
    visibleLeads_().forEach(function (lead) {
      steps.forEach(function (st) {
        var tag = lead.id + ':' + st[0];
        if (failed[tag] || st[1](lead.id, lead)) return;
        if (Date.now() - start > 4 * 60 * 1000) { left++; return; }
        try { st[2](lead.id); done.push(tag); }
        catch (e) { failed[tag] = 1; console.warn(tag + ' failed: ' + (e && e.message)); }
      });
    });
  } finally {
    WARMING_ = false;
    props.setProperty(failKey, JSON.stringify(failed));
  }
  console.log('Pre-researched ' + done.length + ' steps this run. ' + (left ? left + ' steps left: run again.' : 'Nothing left to do.') +
    (Object.keys(failed).length ? ' Failed today (retried tomorrow): ' + Object.keys(failed).join(', ') : ''));
}

/* Run from the editor: map the drive for every job that has none yet (no AI, a few seconds each). */
function warmCommutes() {
  var done = 0, failed = [];
  visibleLeads_().forEach(function (l) {
    var h = cached_(COMMUTE_TAB, l.id);
    if (h && (h.v === 3 || h.remote)) return;
    try { commute_(l.id, false); done++; } catch (e) { failed.push(l.role + ' at ' + l.company + ': ' + (e && e.message)); }
  });
  console.log('Mapped ' + done + ' commutes.' + (failed.length ? ' Failed: ' + failed.join('; ') : ''));
}

/* Run from the editor: check every job's link now and log what was found. */
function checkLinksNow() {
  var leads = notRemoved_(), c = linkChecks_(leads, true), n = { open: 0, closed: 0, search: 0, blocked: 0 };
  leads.forEach(function (l) { var x = c[l.id]; if (x) { n[x.s]++; if (x.s !== 'open') console.log(x.s + ': ' + l.role + ' at ' + l.company + ' (' + l.tab + ')'); } });
  console.log('Checked ' + Object.keys(c).length + ' links: ' + n.open + ' open, ' + n.closed + ' closed, ' + n.search + ' search pages, ' + n.blocked + ' could not be checked.');
}

/* Run from the editor: the same search as the portal's "Find new jobs now" button. */
function scanOtherNow() { scanNow('other'); }

function scanNow(mode) {
  var r = scanRun_(mode === 'other' ? 'other' : 'main'); // no 20-minute wait when run by hand
  console.log('Found ' + r.found + ' openings; ' + r.dup + ' already in the list, ' + r.nolink + ' without a link, ' + r.dead + ' closed or search pages, ' + r.unchecked + ' on sites that block the check.');
  console.log(r.added.length ? 'Added ' + r.added.length + ': ' + r.added.map(function (a) { return a.role + ' at ' + a.company + (a.list === 'low' ? ' (Under 90K)' : a.list === 'other' ? ' (Other Paths)' : ''); }).join('; ') : 'No new jobs this time.');
}

function selfTest() {
  console.log('SHEET_ID set: ' + !!prop_('SHEET_ID') + ', PASSCODE set: ' + !!prop_('PASSCODE') + ', ANTHROPIC_API_KEY set: ' + !!prop_('ANTHROPIC_API_KEY'));
  var leads = readLeads_();
  console.log('Leads read: ' + leads.length + ' (with links: ' + leads.filter(function (l) { return l.link; }).length + ')');
  var r = baseResume_();
  console.log('Base resume: ' + r.experience.length + ' roles, ' + r.skills.length + ' skills, summary ' + (r.summary ? 'yes' : 'missing'));
}
