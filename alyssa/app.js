/* Alyssa's job-search home base. Views: #jobs (dashboard + list), #job/<id> (one job's dashboard),
   #resume and #resume/<id> (resume studio). All data comes from AK.call (api.js). */
(function () {
  "use strict";
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = AK.R.esc;
  const FITS = ["Strongest fit", "Training role", "Stretch", "Ops option"];
  const S = {
    leads: [], aiLeft: null, verify: false,
    f: { fit: "", newOnly: false, q: "", sort: "date", list: "main" },
    job: {},        // per lead: { read, company, contacts, outreach, commute, peeked, busy:{}, err:{} }
    compose: {},    // per lead: { kind, to, subject, body, tips }
    base: null, baseDraft: null, baseDirty: false,
    tail: {}, tailIndex: {}, rmode: "base", rlead: "", sugg: {},
    scan: {}        // "Find new jobs now": { busy, msg }
  };

  /* ---------- small helpers ---------- */
  const pad = (n) => ("0" + n).slice(-2);
  const ymd = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const today = () => ymd(new Date());
  function daysAgo(s) {
    if (!/^\d{4}-\d{2}-\d{2}/.test(s || "")) return null;
    return Math.round((new Date(today() + "T12:00:00") - new Date(s.slice(0, 10) + "T12:00:00")) / 86400000);
  }
  function nice(s) {
    if (!/^\d{4}-\d{2}-\d{2}/.test(s || "")) return s || "";
    const d = new Date(s.slice(0, 10) + "T12:00:00");
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
  }
  function found(s) { const n = daysAgo(s); return n === null ? "" : n <= 0 ? "Found today" : n === 1 ? "Found yesterday" : n < 7 ? "Found " + n + " days ago" : "Found " + nice(s); }
  const isNew = (l) => { const n = daysAgo(l.dateFound); return n !== null && n <= 1; };
  const safeUrl = (u) => (/^https?:\/\//i.test(String(u || "").trim()) ? String(u).trim() : "");
  const fitCls = (f) => "fit-" + (/strong/i.test(f) ? "strongest" : /train/i.test(f) ? "training" : /stretch/i.test(f) ? "stretch" : "ops");
  const lead = (id) => S.leads.find((l) => l.id === id);
  const J = (id) => (S.job[id] = S.job[id] || { busy: {}, err: {} });

  function parsePay(s) {
    s = String(s || "");
    const hourly = /\/\s*h(ou)?r|hourly|per hour/i.test(s);
    const nums = (s.match(/\$?\s*\d[\d,.]*\s*[kK]?/g) || []).map((x) => {
      let v = parseFloat(x.replace(/[$,\s]/g, ""));
      if (/k/i.test(x)) v *= 1000;
      if (hourly) v *= 2080;
      else if (v < 1000) v *= 1000; // "$95–$110K"
      return v;
    }).filter((v) => v >= 20000 && v <= 1000000);
    if (!nums.length) return null;
    return { lo: Math.min.apply(null, nums), hi: Math.max.apply(null, nums) };
  }
  const k = (n) => "$" + Math.round(n / 1000) + "K";

  // The name to search for: the agency for "(via X)" posts, otherwise the company without notes.
  function searchName(c) {
    c = String(c || "");
    const via = c.match(/\bvia\s+([^)]+)\)/i);
    if (via) return via[1].trim();
    return c.replace(/\([^)]*\)/g, "").trim() || c;
  }

  // "Name (note)" split, with recruiter posts spotted: "(via X)" or "(agency; ...)".
  function coInfo(c) {
    c = String(c || "").trim();
    const m = c.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
    const main = (m ? m[1] : c).trim() || c, note = m ? m[2].trim() : "";
    // "Hospitality group" or "Chef-driven hospitality group": a description, not a name.
    const generic = (x) => /\b(group|brand|company|client|hotel|restaurant)s?\b/i.test(x) && !/\s[A-Z]/.test(x.replace(/^\S+/, ""));
    const via = note.match(/^via\s+(.+)$/i);
    if (via) return { name: via[1].trim(), agency: true, client: main, clientNamed: !generic(main) };
    if (/\bagency\b|recruit|staffing|search firm/i.test(note) || /recruit|staffing/i.test(main)) {
      const rest = note.replace(/^\s*(recruiting\s+)?agency\s*[;,:\u2013-]?\s*/i, "");
      const unnamed = !rest || /unnamed|not named|confidential|undisclosed/i.test(rest);
      return { name: main, agency: true, client: unnamed ? "" : rest, clientNamed: !unnamed && !generic(rest) };
    }
    return { name: main, agency: false, note };
  }
  // "for a hospitality group they don't name" / "for Hilton" / "for a client they don't name"
  function clientPhrase(k) {
    if (!k.client) return "a client they don't name";
    if (k.clientNamed) return k.client;
    const d = k.client.charAt(0).toLowerCase() + k.client.slice(1);
    return (/^[aeiou]/i.test(d) ? "an " : "a ") + d + " they don't name";
  }
  const initials = (x) => (String(x).replace(/^the\s+/i, "").match(/[A-Za-z0-9\u00C0-\u024F]+/g) || ["?"]).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
  const AV = ["#12343F", "#5F8D8B", "#1F8A6F", "#3F7FB0", "#7A5C99", "#A65A3F"];
  const avColor = (x) => { let h = 0; for (const ch of String(x)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return AV[h % AV.length]; };
  function coHTML(company, big, where, kind) {
    const k = coInfo(company);
    const chip = '<span class="cochip' + (k.agency ? " rec" : "") + '"><span class="av"' + (k.agency ? "" : ' style="background:' + avColor(k.name) + '"') + ' aria-hidden="true">' +
      esc(initials(k.name)) + '</span><span class="cn">' + esc(k.name) + "</span>" + (k.agency ? '<span class="rectag">Recruiter</span>' : "") + "</span>";
    const sub = k.agency ? "Hiring for " + esc(clientPhrase(k)) : k.note ? esc(k.note) : "";
    return '<div class="corow' + (big ? " big" : "") + '">' + chip + (kind && !k.agency ? '<span class="cokind">' + esc(kind) + "</span>" : "") + (sub ? '<span class="cosub">' + sub + "</span>" : "") + (where ? '<span class="cosub">· ' + esc(where) + "</span>" : "") + "</div>";
  }

  const noPay = (p) => !String(p || "").trim() || /^\s*(pay\s+)?not\s+(listed|posted|stated|given)\.?\s*$/i.test(String(p));
  const estText = (e) => e && e.low ? "$" + Math.round(e.low / 1000) + "K–$" + Math.round(e.high / 1000) + "K" : "";

  let toastT;
  function toast(m, ms) {
    const t = $("#toast"); t.textContent = m; t.classList.remove("hide");
    if (toast.undo) { const b = document.createElement("button"); b.className = "tundo"; b.textContent = "Undo"; const fn = toast.undo; b.onclick = () => { t.classList.add("hide"); fn(); }; t.append(" ", b); toast.undo = null; }
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.add("hide"), ms || 3200);
  }
  async function copy(text, what) {
    try { await navigator.clipboard.writeText(text); toast((what || "Text") + " copied"); }
    catch (e) {
      const ta = document.createElement("textarea"); ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); toast((what || "Text") + " copied"); } catch (e2) { toast("Could not copy. Select the text and copy it by hand."); }
      ta.remove();
    }
  }

  /* Wraps AK.call: tracks the AI counter and sends an expired session back to the gate. */
  async function call(action, data) {
    const r = await AK.call(action, data);
    if (r && r.aiLeft !== undefined && r.aiLeft !== null) S.aiLeft = r.aiLeft;
    if (r && r.apolloLeft !== undefined && r.apolloLeft !== null) S.apolloLeft = r.apolloLeft;
    if (r && !r.ok && (r.code === "passcode" || r.code === "locked")) { AK.pass.set(""); showGate(r.error); }
    return r || { ok: false, error: "No answer from the server." };
  }
  const aiNote = () => (S.aiLeft === null || S.aiLeft === undefined ? "" : '<span class="mut sm">' + S.aiLeft + " AI requests left today</span>");

  /* ---------- gate + boot ---------- */
  function showGate(msg) {
    $("#app").classList.add("hide"); $("#gate").classList.remove("hide");
    const e = $("#gateErr"); if (msg) { e.textContent = msg; e.classList.remove("hide"); } else e.classList.add("hide");
    setTimeout(() => $("#pass").focus(), 50);
  }
  $("#gateForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const v = $("#pass").value.trim(); if (!v) return;
    const b = $("#gateBtn"); b.disabled = true; b.innerHTML = '<span class="spin"></span> Opening';
    AK.pass.set(v);
    const ok = await load();
    b.disabled = false; b.textContent = "Open";
    if (ok) $("#pass").value = "";
  });
  $("#lock").addEventListener("click", () => {
    if (dirty() && !confirm("You have unsaved resume changes. Lock anyway?")) return;
    AK.pass.set(""); S.baseDirty = false; Object.values(S.tail).forEach((t) => (t.dirty = false));
    location.hash = "#jobs"; location.reload();
  });

  async function load() {
    const r = await call("leads");
    if (!r.ok) {
      if (r.code === "passcode" || r.code === "locked") return false;
      if (!AK.pass.get()) { showGate(r.error); return false; }
      $("#gate").classList.add("hide"); $("#app").classList.remove("hide");
      $("#view").innerHTML = '<div class="card"><div class="err">' + esc(r.error) + '</div><p style="margin-top:12px"><button class="btn" id="retry">Try again</button></p></div>';
      $("#retry").onclick = load;
      return false;
    }
    S.leads = (r.leads || []).filter((l) => l && l.id);
    S.verify = !!r.verify;
    S.apollo = !!r.apollo;
    $("#gate").classList.add("hide"); $("#app").classList.remove("hide");
    route();
    fillKinds();
    checkLinks();
    return true;
  }

  // Every job link is checked in the background (twice a day at most): jobs whose posting closed, or whose link
  // is only a search page, come off the list. The Sheet keeps the rows.
  async function checkLinks() {
    const r = await call("links.check");
    if (!r.ok || !Array.isArray(r.leads)) return;
    const keep = {}; r.leads.forEach((l) => { if (l && l.id) keep[l.id] = l; });
    const before = S.leads.length;
    S.leads = S.leads.filter((l) => keep[l.id]).map((l) => Object.assign(l, { linkCheck: keep[l.id].linkCheck || "" }));
    const gone = before - S.leads.length;
    if (gone > 0) toast("Took " + gone + " closed posting" + (gone === 1 ? "" : "s") + " off your list", 5000);
    if (!location.hash || location.hash === "#jobs") viewJobs();
    const m = location.hash.match(/^#job\/(.+)$/);
    if (m && lead(decodeURIComponent(m[1]))) drawHero(decodeURIComponent(m[1]));
  }

  // Companies without a "what it is" label get one, in the background (one AI request labels them all).
  async function fillKinds() {
    if (S.kindsAsked || !S.leads.some((l) => (!l.kind && !coInfo(l.company).agency) || (noPay(l.pay) && !l.payEst))) return;
    S.kindsAsked = true;
    const r = await call("companies.kinds");
    if (!r.ok || !r.kinds) return;
    const key = (c) => String(c || "").toLowerCase().replace(/\s+/g, " ").trim();
    S.leads.forEach((l) => { if (!l.kind) l.kind = r.kinds[key(l.company)] || ""; if (noPay(l.pay) && !l.payEst && r.payEst) l.payEst = r.payEst[l.id] || null; });
    if (!location.hash || location.hash === "#jobs") drawList();
    const m = location.hash.match(/^#job\/(.+)$/);
    if (m) drawHero(decodeURIComponent(m[1]));
  }

  async function boot() {
    const tab = /^#resume/.test(location.hash) ? "resume" : "jobs";
    $$(".tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === tab));
    if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && /[?&]mock\b/.test(location.search)) {
      await new Promise((res) => { const s = document.createElement("script"); s.src = "mock.js"; s.onload = res; s.onerror = res; document.head.appendChild(s); });
    }
    if (AK.pass.get()) {
      $("#app").classList.remove("hide");
      $("#view").innerHTML = '<div class="card"><div class="skel" style="width:40%"></div><div class="skel"></div><div class="skel" style="width:70%"></div></div>';
      await load();
    } else showGate();
  }

  /* ---------- routing ---------- */
  let lastRoute = "";
  function route() {
    if ($("#app").classList.contains("hide")) return;
    const h = location.hash || "#jobs";
    const [name, id] = h.slice(1).split("/");
    $$(".tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === (name === "resume" ? "resume" : "jobs")));
    const key = name + "/" + (id || "");
    if (name === "job" && id) viewJob(decodeURIComponent(id));
    else if (name === "resume") viewResume(id ? decodeURIComponent(id) : "");
    else viewJobs();
    if (key !== lastRoute) { window.scrollTo(0, name === "jobs" || !name ? S.jobsScroll || 0 : 0); lastRoute = key; }
  }
  window.addEventListener("hashchange", () => {
    if (lastRoute.indexOf("jobs/") === 0 || lastRoute === "/") S.jobsScroll = window.scrollY;
    route();
  });
  const dirty = () => S.baseDirty || Object.values(S.tail).some((t) => t.dirty);
  window.addEventListener("beforeunload", (e) => { if (dirty()) { e.preventDefault(); e.returnValue = ""; } });

  /* ================= JOBS: dashboard + list ================= */
  function viewJobs() {
    const nLow = S.leads.filter((l) => l.list === "low").length, nOther = S.leads.filter((l) => l.list === "other").length;
    const L = inList(), isOther = S.f.list === "other";
    const sc = !S.scan.list || S.scan.busy || S.scan.list === S.f.list ? S.scan : {};
    const wk = L.filter(isNew).length;
    const paid = L.map((l) => parsePay(l.pay)).filter(Boolean);
    const range = paid.length ? k(Math.min.apply(null, paid.map((p) => p.lo))) + "–" + k(Math.max.apply(null, paid.map((p) => p.hi))) : "";
    let h = '<div class="lists" role="tablist">' + [["main", "Main list", S.leads.length - nLow - nOther], ["low", "Under $90K", nLow], ["other", "Other paths", nOther]].map(([v, t, n]) =>
      '<button role="tab" aria-selected="' + (S.f.list === v) + '" data-list="' + v + '">' + t + " <span>" + n + "</span></button>").join("") + "</div>";
    h += '<div class="scan"><p class="sum"><b>' + L.length + " jobs</b>" + (wk ? " · " + wk + " new since yesterday" : "") + (range ? " · pay " + range : "") + "</p>" +
      (S.scan.busy ? '<span class="mut sm"><span class="spin"></span> ' + (S.scan.list === "other" ? "Searching for other paths" : "Searching job boards for new openings") + ". This takes 1–3 minutes, and you can keep browsing.</span>"
        : '<button class="btn sm" id="scanGo">' + (isOther ? "Find other paths now" : "Find new jobs now") + "</button>") + "</div>" +
      '<p class="mut sm scanmsg">' + esc(sc.msg || (isOther ? "Roles outside HR that use your people, training and hospitality operations experience: restaurant GM, guest experience, service and training leads, district manager. A few are added every evening." : "New jobs are also added every evening around 5:46 PM.")) + "</p>";
    h += '<div class="bar"><input type="search" id="q" placeholder="Search jobs" value="' + esc(S.f.q) + '" aria-label="Search">' +
      '<select id="fFit" aria-label="Fit"><option value="">Any fit</option>' + FITS.map((f) => '<option value="' + f + '">' + f + "</option>").join("") + "</select>" +
      '<select id="sort" aria-label="Sort"><option value="date">Newest</option><option value="pay">Highest pay</option><option value="fit">Best fit</option></select>' +
      (wk ? '<button class="chip' + (S.f.newOnly ? " on" : "") + '" id="fNew" aria-pressed="' + !!S.f.newOnly + '">New only</button>' : "") + "</div>" +
      '<div id="filterNote" class="mut sm" style="margin:-4px 2px 10px"></div><div class="list" id="list"></div>';
    $("#view").innerHTML = h;
    $("#sort").value = S.f.sort; $("#fFit").value = S.f.fit;
    $$(".lists button").forEach((b) => (b.onclick = () => { S.f.list = b.dataset.list; S.f.newOnly = false; viewJobs(); }));
    $("#fFit").onchange = (e) => { S.f.fit = e.target.value; drawList(); };
    $("#q").oninput = (e) => { S.f.q = e.target.value; drawList(); };
    $("#sort").onchange = (e) => { S.f.sort = e.target.value; drawList(); };
    const nb = $("#fNew"); if (nb) nb.onclick = () => { S.f.newOnly = !S.f.newOnly; viewJobs(); };
    const sg = $("#scanGo"); if (sg) sg.onclick = scanJobs;
    drawList();
  }

  /* Runs the same search as the nightly one, now, and adds what it finds to the list. */
  async function scanJobs() {
    const mode = S.f.list === "other" ? "other" : "main";
    S.scan = { busy: true, list: mode }; viewJobs();
    const r = await call("jobs.scan", { mode });
    const onJobs = () => !location.hash || location.hash === "#jobs";
    if (!r.ok) { S.scan = { msg: r.error, list: mode }; toast(r.error, 6000); if (onJobs()) viewJobs(); return; }
    S.leads = (r.leads || []).filter((l) => l && l.id);
    const add = r.added || [], low = add.filter((a) => a.list === "low").length;
    const skipped = (r.dead || 0) + (r.unchecked || 0);
    const skipNote = skipped ? " Skipped " + skipped + " whose posting was closed or could not be confirmed live." : "";
    const msg = (!add.length ? (mode === "other" ? "Nothing new this time." : "No new jobs this time.") + (skipped ? "" : mode === "other" ? " Everything it found is already in your lists." : " Everything it found is already in your list.")
      : "Added " + add.length + " new job" + (add.length === 1 ? "" : "s") + ": " + add.map((a) => a.role + " at " + a.company).join("; ") + "." + (low ? " " + low + " of them went to the Under $90K list." : "")) + skipNote;
    S.scan = { msg, list: mode };
    toast(add.length ? "Added " + add.length + " new job" + (add.length === 1 ? "" : "s") : "No new jobs this time", 5000);
    if (add.length && add.every((a) => a.list === "low")) S.f.list = "low";
    if (onJobs()) viewJobs();
    S.kindsAsked = false; fillKinds();
  }

  const inList = () => S.leads.filter((l) => (l.list === "low" || l.list === "other" ? l.list : "main") === S.f.list);
  function drawList() {
    const f = S.f, q = f.q.trim().toLowerCase();
    const all = inList();
    let L = all.filter((l) => (!f.fit || l.fit === f.fit) && (!f.newOnly || isNew(l)) &&
      (!q || [l.role, l.company, l.location, l.what, l.how, l.notes, l.privateNotes, l.pay].join(" ").toLowerCase().indexOf(q) >= 0));
    const fitRank = (l) => { const i = FITS.indexOf(l.fit); return i < 0 ? 9 : i; };
    const date = (l) => l.dateFound || "";
    if (f.sort === "pay") L.sort((a, b) => ((parsePay(b.pay) || { hi: -1 }).hi - (parsePay(a.pay) || { hi: -1 }).hi) || date(b).localeCompare(date(a)));
    else if (f.sort === "fit") L.sort((a, b) => fitRank(a) - fitRank(b) || date(b).localeCompare(date(a)));
    else L.sort((a, b) => date(b).localeCompare(date(a)) || fitRank(a) - fitRank(b) || a.row - b.row);
    const active = [f.fit, f.newOnly && "New", q && '"' + f.q.trim() + '"'].filter(Boolean);
    $("#filterNote").innerHTML = active.length ? "Showing " + L.length + " of " + all.length + ": " + esc(active.join(", ")) + ' · <button class="link" id="fClear">Show all</button>' : "";
    const fc = $("#fClear"); if (fc) fc.onclick = () => { S.f = { fit: "", newOnly: false, q: "", sort: S.f.sort, list: S.f.list }; viewJobs(); };
    $("#list").innerHTML = !all.length ? '<div class="card empty" style="grid-column:1/-1">' + (S.f.list === "low" ? "Nothing here yet. The nightly search puts good-fit roles that pay under $90K here, apart from the main list." : S.f.list === "other" ? "Nothing here yet. Tap “Find other paths now” to look for roles outside HR that fit your background, like restaurant GM, guest experience or training lead." : "No leads yet. The nightly search adds new ones around 5:46 PM.") + "</div>"
      : !L.length ? '<div class="card empty" style="grid-column:1/-1">Nothing matches those filters. <button class="link" id="clr2">Clear filters</button></div>'
      : L.map(card).join("");
    const c2 = $("#clr2"); if (c2) c2.onclick = () => { S.f = { fit: "", newOnly: false, q: "", sort: S.f.sort, list: S.f.list }; viewJobs(); };
    $$("[data-del]").forEach((b) => (b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); removeJob(b.dataset.del); }));
  }

  /* Delete: gone from her list at once, with a few seconds to undo. The Sheet row stays; a Removed tab hides it. */
  async function removeJob(id) {
    const i = S.leads.findIndex((l) => l.id === id); if (i < 0) return;
    const l = S.leads[i];
    S.leads.splice(i, 1);
    if (/^#job\//.test(location.hash)) location.hash = "#jobs"; else viewJobs();
    const req = call("job.remove", { id });
    let undone = false;
    const back = async () => {
      undone = true;
      S.leads.splice(Math.min(i, S.leads.length), 0, l);
      if (!location.hash || location.hash === "#jobs") viewJobs();
      await req; // the delete lands first, then the undo
      const u = await call("job.remove", { id, undo: true });
      if (!u.ok) toast(u.error);
    };
    toast.undo = back;
    toast("Deleted " + l.role, 7000);
    const r = await req;
    if (!r.ok && !undone) { toast.undo = null; S.leads.splice(Math.min(i, S.leads.length), 0, l); if (!location.hash || location.hash === "#jobs") viewJobs(); toast("Could not delete it: " + r.error, 6000); }
  }

  // The posting link. A link on a job board that blocks our check gets a Google search beside it, in case it has closed.
  function postingBtn(l) {
    const u = safeUrl(l.link);
    if (!u) return "";
    const q = "https://www.google.com/search?q=" + encodeURIComponent(l.role + " " + String(l.company || "").replace(/\([^)]*\)/g, " ") + " job");
    return '<a class="btn o sm" href="' + esc(u) + '" target="_blank" rel="noopener">Open the posting ↗</a>' +
      (l.linkCheck === "blocked" ? '<a class="btn x sm" href="' + esc(q) + '" target="_blank" rel="noopener" title="This job board blocks our check, so the link may be out of date">Find it on Google ↗</a>' : "");
  }

  function card(l) {
    const what = String(l.what || "").split(/(?<=\.)\s/)[0];
    return '<a class="lead" href="#job/' + encodeURIComponent(l.id) + '"><button class="del" type="button" data-del="' + esc(l.id) + '" aria-label="Delete this job" title="Delete this job">✕</button><div class="row" style="gap:6px">' +
      '<span class="pill ' + fitCls(l.fit) + '">' + esc(l.fit || "Fit?") + "</span>" + (isNew(l) ? '<span class="pill new">New</span>' : "") + driveRing(l.drive) +
      "</div>" + "<h3>" + esc(l.role) + "</h3>" + coHTML(l.company, false, "", l.kind) +
      '<div class="pay">' + (noPay(l.pay) ? '<span class="nopay">Pay: not listed</span>' + (l.payEst ? ' <span class="est" title="' + esc(l.payEst.basis || "An estimate, not from the posting") + '">Est. ' + esc(estText(l.payEst)) + "</span>" : "") : esc(l.pay)) + "</div>" +
      '<div class="meta"><span>' + esc(l.location) + "</span><span>" + esc(found(l.dateFound)) + "</span></div>" +
      (what ? '<p class="what">' + esc(what) + "</p>" : "") +
      (l.list === "other" && l.how ? '<p class="why"><b>Why it could suit you:</b> ' + esc(String(l.how).split(/(?<=\.)\s/)[0]) + "</p>" : "") + "</a>";
  }

  /* ================= ONE JOB: its dashboard ================= */
  async function viewJob(id) {
    const l = lead(id);
    if (!l) { $("#view").innerHTML = '<a class="back" href="#jobs">← All jobs</a><div class="card empty">This job is not in your list anymore. It may have been removed from the Sheet.</div>'; return; }
    const j = J(id);
    const what = [l.what, l.how].filter(Boolean).join(" ").split(/(?<=[.!?])\s+/).filter((x) => x.trim());
    let h = '<a class="back" href="#jobs">← All jobs</a>';
    h += '<section class="card hero" id="hero"></section>';
    h += '<section class="card sec" id="sec-reach"></section>';
    h += '<section class="card sec" id="sec-read"></section>';
    h += '<section class="card sec" id="sec-company"></section>';
    h += '<section class="card sec"><h2>The role</h2>' + (what.length ? bul(what, 4) : '<p class="mut sm">No description in the Sheet.</p>') +
      (what.length > 4 || l.notes ? pop("More about the role", (what.length > 4 ? bul(what.slice(4)) : "") + (l.notes ? '<p class="sm">' + esc(l.notes) + "</p>" : "")) : "") +
      '<div class="row" style="margin-top:12px">' + postingBtn(l) +
      '<a class="btn o sm" data-rmode="tailor" href="#resume/' + encodeURIComponent(id) + '">' + (S.tailIndex[id] ? "Open my tailored resume" : "Tailor my resume for this job") + "</a>" +
      (S.tailIndex[id] ? '<a class="btn sm" data-rmode="page" href="#resume/' + encodeURIComponent(id) + '">Edit my resume as a PDF</a>' : "") + "</div></section>";
    $("#view").innerHTML = h;
    $$("[data-rmode]").forEach((a) => (a.onclick = () => openResume(id, a.dataset.rmode === "page")));
    drawHero(id); drawRead(id); drawCompany(id); drawReach(id);
    if (!j.peeked && !j.busy.peek) {
      j.busy.peek = true; drawRead(id); drawCompany(id); drawReach(id);
      const r = await call("job.peek", { id });
      j.busy.peek = false; j.peeked = r.ok;
      if (r.ok) { j.read = r.read || null; j.company = r.company || null; j.contacts = r.contacts || null; j.apollo = r.apollo || null; j.outreach = r.outreach || []; if (r.apolloOn !== undefined) S.apollo = !!r.apolloOn; }
      else j.err.peek = r.error;
      if (onJob(id)) { drawHero(id); drawRead(id); drawCompany(id); drawReach(id); }
    }
    // Opening a job researches it: whatever is not cached yet runs now.
    if (j.peeked && !digging(j)) runDig(id);
  }

  /* Short, scannable pieces: the first sentence of each point, a bullet list, a fold-out. */
  const brief = (x, n) => { x = String(x || "").trim(); const f = x.split(/(?<=[.!?])\s+/)[0] || x; n = n || 150; return f.length > n ? f.slice(0, n).replace(/\s+\S*$/, "") + "…" : f; };
  const bul = (arr, n) => '<ul class="bul">' + (arr || []).filter(Boolean).slice(0, n || 99).map((x) => "<li>" + esc(brief(x)) + "</li>").join("") + "</ul>";
  const pop = (title, inner) => '<details class="pop"><summary>' + title + "</summary><div>" + inner + "</div></details>";
  const real = (v) => v && !/^not found|^unknown|^n\/a|^not yet/i.test(String(v).trim());
  // Plus / minus lists for what is good and what to watch.
  const pm = (arr, n, con) => '<ul class="pm' + (con ? " con" : "") + '">' + (arr || []).filter(real).slice(0, n || 99).map((x) => "<li>" + esc(brief(x)) + "</li>").join("") + "</ul>";
  const sub = (label, inner, cls) => '<div class="subsec"><h3 class="lbl' + (cls ? " " + cls : "") + '">' + label + "</h3>" + inner + "</div>";
  const clock = (m) => { m = ((m % 1440) + 1440) % 1440; const h = Math.floor(m / 60), mm = m % 60; return (h % 12 || 12) + ":" + ("0" + mm).slice(-2) + (h < 12 ? " AM" : " PM"); };
  const driveTone = (m) => (m <= 30 ? "ok" : m <= 50 ? "warn" : "bad");
  function avgDrive(c) {
    if (!c) return null;
    if (c.remote) return "remote";
    const L = c.legs || [], t = L.find((g) => g.dir === "there" && g.min > 0), h = L.filter((g) => g.dir === "home" && g.min > 0).map((g) => g.min);
    const there = t ? t.min : c.driveAm > 0 ? c.driveAm : null, back = h.length ? h.reduce((a, b) => a + b, 0) / h.length : c.drivePm > 0 ? c.drivePm : null;
    if (there == null && back == null) return null;
    return Math.round(there == null ? back : back == null ? there : (there + back) / 2);
  }
  function driveRing(d) {
    if (d === "remote") return '<span class="dring ok" title="Remote: no commute"><b>WFH</b><small>remote</small></span>';
    if (!(d > 0)) return "";
    return '<span class="dring ' + driveTone(d) + '" title="Average drive: 8 AM there and the drive home, about ' + d + ' minutes each way"><b>' + d + "</b><small>min</small></span>";
  }
  const rateTone = (v) => (v >= 4 ? "ok" : v >= 3.5 ? "acc" : v >= 3 ? "warn" : "bad");
  const pctTone = (p) => (p >= 75 ? "ok" : p >= 55 ? "warn" : "bad");

  /* A review site's free-text rating, pulled apart into an overall score, percentages, category scores and a count. */
  function parseRating(r) {
    const t = String(r.rating || ""), rv = String(r.reviews || "");
    const o = (t.match(/(\d(?:\.\d+)?)\s*(?:\/\s*5|out of 5)/i) || [])[1];
    const pcts = [];
    t.replace(/(\d{1,3})\s*%\s*(?:of employees\s+)?(?:would\s+)?([a-z][a-z ]*)/gi, (m0, p, w) => {
      const label = /recommend/i.test(w) ? "Recommend" : /ceo/i.test(w) ? "Approve of CEO" : "";
      if (label && !pcts.some((x) => x.label === label)) pcts.push({ p: Math.min(100, +p), label });
      return m0;
    });
    const subs = [];
    t.replace(/([A-Za-z][A-Za-z&\/\- ]{2,28}?)\s*(?:at|:)?\s*(\d\.\d)\b(?!\s*\/\s*5)/g, (m0, lab, v) => {
      lab = lab.trim().replace(/^(with|and|about|average|overall)\s+/i, "");
      if (!lab || /overall|rating|average|about|category|reviews/i.test(lab) || +v > 5) return m0;
      subs.push({ label: lab.charAt(0).toUpperCase() + lab.slice(1), v: +v });
      return m0;
    });
    const cm = (rv + " " + t).match(/([\d,]+)\s+(?:management\s+)?reviews?/i);
    const count = cm && cm[1] !== "0" ? cm[1] : "";
    const note = real(rv) ? rv.replace(/[\d,]+\s+(?:management\s+)?reviews?/i, "").replace(/[()]/g, "").replace(/^[\s;,.\-]+|[\s;,.\-]+$/g, "") : "";
    return { overall: o ? +o : null, pcts, subs: subs.slice(0, 4), count, note };
  }

  function ratingTile(r) {
    const x = parseRating(r), link = safeUrl(r.url);
    let h = '<div class="rt"><div class="rt-top"><b>' + esc(r.site) + "</b>" + (link ? '<a href="' + esc(link) + '" target="_blank" rel="noopener">Reviews ↗</a>' : "") + "</div>";
    if (x.overall !== null) h += '<div class="rt-score"><span class="rt-n ' + rateTone(x.overall) + '">' + x.overall.toFixed(1) + '</span><span class="rt-of">/ 5</span><span class="stars" aria-hidden="true"><span style="width:' + Math.round(x.overall / 5 * 100) + '%"></span></span></div>';
    if (x.pcts.length) h += '<div class="rings">' + x.pcts.map((q) => '<div class="ringw"><div class="ring ' + pctTone(q.p) + '" style="--p:' + q.p + '"><span>' + q.p + "%</span></div><small>" + esc(q.label) + "</small></div>").join("") + "</div>";
    if (x.subs.length) h += '<div class="rt-subs">' + x.subs.map((q) => '<div class="sb"><span>' + esc(q.label) + '</span><div class="bar"><i class="' + rateTone(q.v) + '" style="width:' + Math.round(q.v / 5 * 100) + '%"></i></div><b>' + q.v.toFixed(1) + "</b></div>").join("") + "</div>";
    if (x.overall === null && !x.pcts.length && !x.subs.length) h += '<p class="mut sm" style="margin:6px 0 0">' + (real(r.rating) ? esc(brief(r.rating, 80)) : "No rating found") + "</p>";
    const ft = [x.count && x.count + " reviews", x.note && brief(x.note, 50)].filter(Boolean).join(" · ");
    return h + (ft ? '<div class="rt-ft">' + esc(ft) + "</div>" : "") + "</div>";
  }

  /* At-a-glance tiles: a big number or word, with a small label under it. */
  function statTiles(c, org) {
    const out = [];
    const num = (s, words) => { const m = String(s || "").match(new RegExp("([\\d,]+\\+?)(?:\\s*[-–]\\s*([\\d,]+\\+?))?\\s*(" + words + ")", "i")); return m ? { v: m[1] + (m[2] ? "–" + m[2] : ""), l: m[3].toLowerCase() } : null; };
    const emp = org && org.employees ? { v: Number(org.employees).toLocaleString(), l: "employees" } : real(c.size) ? num(c.size, "employees") : null;
    if (emp) out.push(emp);
    const loc = real(c.locations) ? num(c.locations, "properties|hotels|locations|restaurants|cafés|cafes|sites|venues|rooms") || num(c.size, "locations|restaurants|cafés|cafes|rooms|properties") : null;
    if (loc) out.push(loc);
    const own = real(c.ownership) ? String(c.ownership).split(/[;.(]|,\s/)[0].trim() : "";
    if (own && own.length <= 26) out.push({ v: own, l: "ownership", small: true });
    if (org && org.industry && out.length < 4) out.push({ v: org.industry, l: "industry", small: true });
    return out.length ? '<div class="stats">' + out.map((t) => '<div class="stat"><b' + (t.small ? ' class="sm"' : "") + ">" + esc(t.v) + "</b><small>" + esc(t.l) + "</small></div>").join("") + "</div>" : "";
  }

  /* Both ways: leave home at 8 AM, and leave work at 4 PM or 6 PM, with the time she arrives. */
  function commuteHTML(c) {
    if (!c || c.remote || !c.driveAm) return "";
    const legs = c.legs || [{ dir: "there", leave: 510, min: c.driveAm }].concat(c.drivePm ? [{ dir: "home", leave: 1050, min: c.drivePm }] : []);
    const max = Math.max(60, ...legs.map((g) => g.min));
    return '<div class="cm"><h3 class="lbl">Your commute</h3>' + legs.map((g) => {
      const there = g.dir === "there", t = driveTone(g.min);
      return '<div class="cm-row"><span class="cm-dir ' + (there ? "there" : "home") + '" aria-hidden="true">' + (there ? "→" : "←") + "</span>" +
        '<div class="cm-t"><b>' + (there ? "Leave home " : "Leave work ") + clock(g.leave) + "</b><span>" + (there ? "Arrive " : "Home by ") + clock(g.leave + g.min) + "</span></div>" +
        '<div class="bar"><i class="' + t + '" style="width:' + Math.round(g.min / max * 100) + '%"></i></div><b class="cm-min ' + t + '">' + g.min + " min</b></div>";
    }).join("") + '<p class="mut sm" style="margin:6px 0 0">' + esc([c.miles && c.miles + " mi", c.route].filter(Boolean).join(" · ")) + (c.legs ? "" : " · times are from an older estimate") + "</p></div>";
  }

  /* Research: every step at once. Each is its own request, so none hits Apps Script's time limit.
     Apollo goes last because it looks in the companies the contact search identified. */
  const digging = (j) => !!(j.busy.read || j.busy.company || j.busy.contacts || j.busy.apollo || j.busy.commute);
  const agencyPost = (id) => coInfo(lead(id).company).agency || !!(J(id).contacts && J(id).contacts.is_agency);
  function digMissing(id) {
    const j = J(id), ag = agencyPost(id);
    return { read: !j.read, company: !j.company, contacts: !ag && !j.contacts, apollo: !ag && S.apollo && !j.apollo, commute: !j.commute };
  }
  async function runDig(id) {
    const j = J(id), m = digMissing(id);
    if (m.read && !j.err.read) runRead(id, false);
    if (m.company && !j.err.company) runCompany(id, false);
    if (m.commute && !j.busy.commute && !j.err.commute) runCommute(id, false);
    if (m.contacts && !j.err.contacts) await runContacts(id, false);
    if (m.apollo && !J(id).apollo && !J(id).err.apollo && !J(id).busy.apollo) runApollo(id, false, "");
    drawHero(id);
  }
  const onJob = (id) => location.hash === "#job/" + encodeURIComponent(id) && $("#hero");

  function drawHero(id) {
    const l = lead(id), j = J(id), el = $("#hero"); if (!el) return;
    const c = j.commute, rd = j.read;
    const fact = (t, v) => '<div class="fact"><small>' + t + "</small><b>" + v + "</b></div>";
    const spin = '<span class="spin"></span>';
    const drive = c && c.remote ? "Remote" : c && c.driveAm ? esc(c.driveAm + " min") : j.busy.commute ? spin : "—";
    const tone = c && c.driveAm ? (c.driveAm <= 30 ? "ok" : c.driveAm <= 50 ? "warn" : "bad") : "";

    const map = c && c.map ? '<img class="map" src="' + c.map + '" alt="Map of the drive to ' + esc(c.destLabel || l.company) + '">'
      : j.busy.commute ? '<div class="map mapph">' + spin + "</div>" : "";
    el.innerHTML = '<div class="herogrid' + (map ? "" : " nomap") + '"><div>' +
      '<div class="row" style="gap:6px"><span class="pill ' + fitCls(l.fit) + '">' + esc(l.fit) + "</span>" +
      (isNew(l) ? '<span class="pill new">New</span>' : "") + (l.list === "low" ? '<span class="pill">Under $90K list</span>' : l.list === "other" ? '<span class="pill path">Other path</span>' : "") + "</div>" +
      "<h1>" + esc(l.role) + "</h1>" + coHTML(l.company, true, l.location, l.kind) +
      '<div class="facts f3">' + (noPay(l.pay) && l.payEst ? fact("Pay · estimate", esc("~" + estText(l.payEst)) + '<span class="estnote">Not listed. ' + esc(l.payEst.basis || "") + "</span>") : fact("Pay", esc(noPay(l.pay) ? "Not listed" : l.pay))) +
      fact("Fit", rd ? esc(rd.fit_score + " / 10") : j.busy.read ? spin : "—") +
      fact("Drive at 8 AM", '<span class="' + tone + '">' + drive + "</span>") + "</div>" +
      commuteHTML(c) +
      (j.err.commute && !c ? '<p class="mut sm" style="margin:8px 0 0">Could not map the drive. <button class="lnk" id="cmRetry">Try again</button></p>' : "") +
      '<div class="row" style="margin-top:12px">' + postingBtn(l) +
      (c && safeUrl(c.directions) ? '<a class="btn x sm" href="' + esc(safeUrl(c.directions)) + '" target="_blank" rel="noopener">Directions ↗</a>' : "") +
      '<button class="btn x sm delbtn" type="button" id="jobDel">Delete this job</button></div>' +
      "</div>" + (map ? "<div>" + map + "</div>" : "") + "</div>" +
      (digging(j) || j.busy.peek ? '<p class="mut sm" style="margin:12px 0 0">' + spin + " Researching: fit, company, and who to contact…</p>" : "");
    const rt = $("#cmRetry"); if (rt) rt.onclick = () => runCommute(id, true);
    const dl = $("#jobDel"); if (dl) dl.onclick = () => removeJob(id);
  }

  /* Shared states for the AI cards. */
  function loadingHTML(title, msg) {
    return "<h2>" + title + '</h2><p class="mut sm"><span class="spin"></span> ' + esc(msg) + '</p><div class="skel" style="width:60%"></div><div class="skel"></div><div class="skel" style="width:80%"></div>';
  }
  function errHTML(msg, btnId) { return '<div class="err" role="alert">' + esc(msg) + '</div><p style="margin-top:10px"><button class="btn o sm" id="' + btnId + '">Try again</button></p>'; }
  const stamp = (s) => (s ? '<span class="mut sm">Updated ' + esc(nice(s.slice(0, 10))) + "</span>" : "");

  /* ---------- AI fit read ---------- */
  async function runRead(id, refresh) {
    const j = J(id); j.busy.read = true; j.err.read = ""; drawRead(id); drawHero(id);
    const r = await call("ai.read", { id, refresh });
    j.busy.read = false;
    if (r.ok) j.read = r.read; else j.err.read = r.error;
    if (onJob(id)) { drawRead(id); drawHero(id); }
  }

  function drawRead(id) {
    const j = J(id), el = $("#sec-read"); if (!el) return;
    if (j.busy.read) { el.innerHTML = loadingHTML("Quick read", "Reading the posting against your resume…"); return; }
    if (j.busy.peek && !j.read) { el.innerHTML = loadingHTML("Quick read", "Checking for an earlier read…"); return; }
    const r = j.read;
    if (!r) {
      el.innerHTML = "<h2>Quick read</h2>" + (j.err.read ? errHTML(j.err.read, "readRetry") : '<p class="mut sm">Not read yet.</p><button class="btn o sm" id="readRetry">Read it now</button>');
      const b = $("#readRetry"); if (b) b.onclick = () => runRead(id, false);
      return;
    }
    const n = Number(r.fit_score) || 0;
    const cls = n >= 8 ? "hi" : n >= 6 ? "" : n >= 4 ? "lo" : "vlo";
    const cav = (r.caveats || []).slice();
    const ns = r.next_steps || {};
    const gaps = r.gaps || [];
    let h = '<div class="hd"><h2>Quick read</h2>' + stamp(r.generated) + '<button class="btn x sm" id="readRef">Refresh</button></div>';
    h += '<div class="score"><div class="ring big ' + (n >= 8 ? "ok" : n >= 6 ? "acc" : n >= 4 ? "warn" : "bad") + '" style="--p:' + n * 10 + '"><span>' + esc(n || "?") + '<small>/10</small></span></div><b style="font-weight:500;color:var(--ink)">' + esc(brief(r.verdict, 160)) + "</b></div>";
    if (r.fetched === false || cav.length) h += '<div class="caveat">⚠ ' + esc(r.fetched === false ? "Couldn't open the posting, so this is based on the Sheet's details." : brief(cav[0], 120)) +
      (cav.length > (r.fetched === false ? 0 : 1) ? ' <details class="inl"><summary>more</summary>' + bul(cav) + "</details>" : "") + "</div>";
    h += '<div class="subsec"><div class="kv"><div><h3 class="lbl ok">Why you fit</h3>' + pm(r.lead_with, 3) + "</div>" +
      '<div><h3 class="lbl warn">Watch out for</h3>' + (gaps.length ? pm(gaps.map((g) => g.gap), 3, true) : '<p class="mut sm">Nothing major.</p>') + "</div></div></div>";
    if (ns.decision) h += '<p class="next"><span class="pill ' + (/skip/i.test(ns.decision) ? "st-pass" : /now/i.test(ns.decision) ? "st-interviewing" : "st-applied") + '">' + esc(ns.decision) + "</span> " + esc(brief(ns.why, 140)) + "</p>";
    let more = "";
    if ((r.interview_questions || []).length) more += pop("Likely interview questions (" + r.interview_questions.length + ")", r.interview_questions.map((q) => '<div class="qa"><b>' + esc(q.question) + '</b><br><span class="mut sm">Your story:</span> <span class="sm">' + esc(brief(q.story, 220)) + "</span></div>").join(""));
    if (gaps.length) more += pop("How to handle the gaps", gaps.map((g) => '<div class="qa"><b>' + esc(brief(g.gap)) + '</b><br><span class="sm">' + esc(brief(g.how_to_address, 220)) + "</span></div>").join(""));
    if ((r.resume_tweaks || []).length) more += pop("Resume tweaks", bul(r.resume_tweaks) + '<a class="btn o sm" href="#resume/' + encodeURIComponent(id) + '">Tailor my resume →</a>');
    if (r.outreach_angle) more += pop("Cover letter angle", '<p class="sm">' + esc(r.outreach_angle) + '</p><div class="row"><button class="btn o sm" id="angleCopy">Copy</button></div>');
    if (ns.posting_check || ns.who_to_contact) more += pop("Next steps", bul([ns.posting_check, ns.who_to_contact]));
    if (more) h += '<div class="pops">' + more + "</div>";
    el.innerHTML = h;
    void cls;
    $("#readRef").onclick = () => { if (confirm("Get a fresh read? It uses 1 of today's AI requests.")) runRead(id, true); };
    const ac = $("#angleCopy"); if (ac) ac.onclick = () => copy(r.outreach_angle, "Angle");
  }

  /* ---------- company read ---------- */
  async function runCompany(id, refresh) {
    const j = J(id); j.busy.company = true; j.err.company = ""; drawCompany(id); drawHero(id);
    const r = await call("ai.company", { id, refresh });
    j.busy.company = false;
    if (r.ok) {
      const hadAddr = j.company && j.company.likely_office && j.company.likely_office.address;
      j.company = r.company;
      const lo = r.company.likely_office || {};
      // A street address sharpens the commute, which was first mapped to the city in the listing.
      if (!hadAddr && lo.address && /high|medium/.test(lo.confidence)) { j.commute = null; j.err.commute = ""; runCommute(id, false); }
    } else j.err.company = r.error;
    if (onJob(id)) { drawCompany(id); drawHero(id); }
  }

  function reviewLinks(l) {
    const n = searchName(l.company), e = encodeURIComponent;
    return [["Glassdoor", "https://www.glassdoor.com/Search/results.htm?keyword=" + e(n)], ["Indeed reviews", "https://www.google.com/search?q=" + e(n + " reviews site:indeed.com/cmp")],
      ["Reddit", "https://www.google.com/search?q=" + e('"' + n + '" working there site:reddit.com')], ["News", "https://news.google.com/search?q=" + e('"' + n + '"')]]
      .map(([t, u]) => '<a class="btn o sm" href="' + esc(u) + '" target="_blank" rel="noopener">' + t + " ↗</a>").join("");
  }
  const ext = (u, t) => (safeUrl(u) ? '<a href="' + esc(safeUrl(u)) + '" target="_blank" rel="noopener">' + esc(t || "source") + " ↗</a>" : esc(t || ""));

  function drawCompany(id) {
    const j = J(id), l = lead(id), el = $("#sec-company"); if (!el) return;
    if (j.busy.company) { el.innerHTML = loadingHTML("The company", "Searching news and employee reviews…"); return; }
    if (j.busy.peek && !j.company) { el.innerHTML = loadingHTML("The company", "Checking for an earlier read…"); return; }
    const c = j.company;
    const org = ((j.apollo && j.apollo.orgs) || []).filter((o) => !o.notFound && o.role !== "agency")[0];
    if (!c) {
      el.innerHTML = "<h2>The company</h2>" + (j.err.company ? errHTML(j.err.company, "coRetry") : '<p class="mut sm">Not researched yet.</p><button class="btn o sm" id="coRetry">Research it now</button>') +
        pop("Read reviews yourself", '<div class="row">' + reviewLinks(l) + "</div>");
      const b = $("#coRetry"); if (b) b.onclick = () => runCompany(id, false);
      return;
    }
    const th = c.employee_themes || {};
    const found = (c.sources || []).length > 0;
    let h = '<div class="hd"><h2>The company</h2>' + stamp(c.generated) + '<button class="btn x sm" id="coRef">Refresh</button></div>';
    if (c.is_agency_post || real(c.agency_note) && /agency/i.test(c.agency_note)) h += '<p class="caveat">⚠ ' + esc(brief(c.agency_note || "Agency posting: the employer is not named. Ask the recruiter.", 140)) + "</p>";
    const line = found && real(c.bottom_line) ? brief(c.bottom_line, 200) : org && org.about ? brief(org.about, 200) : real(c.overview) ? brief(c.overview, 200) : "";
    h += '<p class="coname">' + esc(real(c.company) ? c.company : l.company) + "</p>" + (line ? '<p class="bline">' + esc(line) + "</p>" : "");
    const flags = (c.red_flags || []).filter((f) => real(f.issue));
    if (flags.length) h += '<div class="flags" role="note"><div class="flags-hd">⚑ Red flags · ' + flags.length + '</div><ul>' + flags.slice(0, 3).map((f) => "<li><b>" + esc(f.issue) + "</b>" + (f.detail ? " " + esc(brief(f.detail, 130)) : "") + " " + ext(f.url, "source") + "</li>").join("") + "</ul></div>";
    else if (found) h += '<div class="flags none">✓ No red flags found in the search</div>';
    const tiles = statTiles(c, org);
    if (tiles) h += sub("At a glance", tiles);
    const rts = (c.ratings || []).filter((r) => r && r.site);
    if (rts.length) h += sub("Employee ratings", '<div class="rts">' + rts.map(ratingTile).join("") + "</div>");
    const pros = (th.pros || []).filter(real), cons = (th.cons || []).filter(real);
    if (pros.length || cons.length) h += sub("What employees say", '<div class="kv"><div><h3 class="lbl ok">Like</h3>' + (pros.length ? pm(pros, 3) : '<p class="mut sm">Nothing found.</p>') +
      '</div><div><h3 class="lbl warn">Dislike</h3>' + (cons.length ? pm(cons, 3, true) : '<p class="mut sm">Nothing found.</p>') + "</div></div>");
    if (!found && !org) h += '<p class="mut sm">The search found little about this employer. The links below go straight to reviews.</p>';
    let more = "";
    if ((c.news || []).length) more += pop("Recent news (" + c.news.length + ")", '<ul class="bul">' + c.news.map((n) => "<li>" + (n.date ? '<span class="mut">' + esc(n.date) + "</span> " : "") + ext(n.url, n.headline) + "</li>").join("") + "</ul>");
    if ((c.questions_to_ask || []).length) more += pop("Questions to ask them", bul(c.questions_to_ask));
    more += pop("Read reviews yourself", '<div class="row">' + reviewLinks(l) + "</div>");
    if ((c.sources || []).length) more += pop("Sources (" + c.sources.length + ")", '<ul class="bul sm">' + c.sources.map((x) => "<li>" + ext(x.url, x.title || x.url) + "</li>").join("") + "</ul>");
    h += '<div class="pops">' + more + "</div>";
    el.innerHTML = h;
    $("#coRef").onclick = () => { if (confirm("Research the company again? It uses 1 of today's AI requests.")) runCompany(id, true); };
  }

  /* ---------- commute ---------- */
  async function runCommute(id, refresh) {
    const j = J(id); j.busy.commute = true; j.err.commute = ""; drawCommute(id); drawHero(id);
    const r = await call("commute", { id, refresh });
    j.busy.commute = false;
    if (r.ok) { j.commute = r.commute; const l = lead(id); if (l) l.drive = avgDrive(r.commute); } else j.err.commute = r.error;
    if (onJob(id)) { drawCommute(id); drawHero(id); }
  }

  function drawCommute(id) { drawHero(id); }

  /* ---------- reach out: find the person, write the email ---------- */
  const comp = (id) => (S.compose[id] = S.compose[id] || { kind: "recruiter", to: "", subject: "", body: "", tips: [] });

  async function runContacts(id, refresh) {
    const j = J(id); j.busy.contacts = true; j.err.contacts = ""; drawReach(id);
    const r = await call("contacts.find", { id, refresh });
    j.busy.contacts = false;
    if (r.ok) j.contacts = r.contacts; else j.err.contacts = r.error;
    if (onJob(id)) drawReach(id);
  }

  async function runApollo(id, refresh, domain) {
    const j = J(id); j.busy.apollo = true; j.err.apollo = ""; j.needDomain = false; if (onJob(id)) { drawReach(id); drawHero(id); }
    const r = await call("apollo.dig", { id, refresh, domain });
    j.busy.apollo = false;
    if (r.ok) { j.apollo = r.apollo || null; j.needDomain = !!r.needDomain; } else j.err.apollo = r.error;
    if (onJob(id)) { drawReach(id); drawHero(id); drawCompany(id); }
  }
  const apolloNote = () => (S.apolloLeft === undefined || S.apolloLeft === null ? "" : '<span class="mut sm">' + S.apolloLeft + " Apollo credits left today</span>");

  function apolloHTML(id) {
    // Apollo people are drawn with everyone else in drawReach; this keeps only the "wrong company?" fix.
    const j = J(id), a = j.apollo;
    const form = '<div class="row" style="margin-top:6px"><input type="text" id="apDomain" placeholder="company.com" style="max-width:200px" aria-label="Company website"><button class="btn o sm" id="apGo">Look up</button></div>';
    if (j.err.apollo) return '<p class="mut sm" id="apollo">Apollo: ' + esc(j.err.apollo) + ' <button class="lnk" id="apRetry">Try again</button></p>';
    const none = !a || !(a.orgs || []).some((o) => !o.notFound);
    return '<div id="apollo">' + pop(none ? "Apollo couldn't find this company. Type its website" : "Wrong company in Apollo?", form) + "</div>";
  }

  function bindApollo(id) {
    const j = J(id), c = comp(id), el = $("#sec-reach"); if (!el) return;
    const go = $("#apGo"); if (go) go.onclick = () => { const d = $("#apDomain"); runApollo(id, !!(d && d.value.trim()), d ? d.value.trim() : ""); };
    const rt = $("#apRetry"); if (rt) rt.onclick = () => runApollo(id, false, "");
    const rf = $("#apRef"); if (rf) rf.onclick = () => runApollo(id, true, "");
    const P = (j.apollo && j.apollo.people) || [];
    $$("[data-areveal]", el).forEach((b) => (b.onclick = async () => {
      const p = P[+b.dataset.areveal];
      if (!confirm("Get " + p.first + "'s work email from Apollo? It uses 1 Apollo credit.")) return;
      b.disabled = true; b.innerHTML = '<span class="spin"></span>';
      const r = await call("apollo.reveal", { id, personId: p.id });
      if (r.ok) Object.assign(p, r.person); else toast(r.error);
      if (onJob(id)) drawReach(id);
    }));
    $$("[data-awrite]", el).forEach((b) => (b.onclick = () => {
      const p = P[+b.dataset.awrite];
      draftFor(id, { name: p.name, title: p.title, org: p.org, email: p.email, recruiter: /recruit|talent/i.test(p.title) || p.role === "agency" });
    }));
    $$("[data-acopy]", el).forEach((b) => (b.onclick = () => copy(P[+b.dataset.acopy].email, "Email")));
  }

  function personHTML(p, i) {
    const linked = safeUrl(p.linkedin) ? '<a class="btn x sm" href="' + esc(safeUrl(p.linkedin)) + '" target="_blank" rel="noopener">LinkedIn ↗</a>' : "";
    if (p.email) {
      const guess = p.email_status === "pattern_guess" && p._verify !== "valid";
      return '<div class="hit' + (guess ? " guess" : "") + '"><div class="hitlbl">' + (guess ? "Likely email (pattern guess, verify)" : "✓ Email found") + "</div>" +
        '<div class="hitem">' + esc(p.email) + "</div>" +
        '<div class="sm"><b>' + esc(p.name) + "</b>" + (p.title ? " · " + esc(brief(p.title, 70)) : "") + "</div>" +
        '<div class="row" style="margin-top:8px"><button class="btn sm" data-write="' + i + '">Draft email</button><button class="btn o sm" data-copyem="' + i + '">Copy</button>' +
        (S.verify && !p._verify ? '<button class="btn x sm" data-verify="' + i + '">Verify</button>' : "") + linked + "</div></div>";
    }
    return '<div class="prow"><div class="pwho"><b>' + esc(p.name) + "</b>" + (p.title ? ' <span class="mut">' + esc(brief(p.title, 60)) + "</span>" : "") + '<div class="mut sm">No email found</div></div>' +
      '<div class="row">' + linked + '<button class="btn x sm" data-write="' + i + '">Draft</button></div></div>';
  }

  function apolloRow(p, i) {
    const nm = p.revealed ? p.name : [p.first, p.last].filter(Boolean).join(" ");
    if (p.revealed && p.email) return '<div class="hit' + (p.emailStatus === "verified" ? "" : " guess") + '"><div class="hitlbl">' + (p.emailStatus === "verified" ? "✓ Email found (Apollo, verified)" : "Email from Apollo (" + esc(p.emailStatus) + ")") + "</div>" +
      '<div class="hitem">' + esc(p.email) + '</div><div class="sm"><b>' + esc(nm) + "</b>" + (p.title ? " · " + esc(brief(p.title, 70)) : "") + "</div>" +
      '<div class="row" style="margin-top:8px"><button class="btn sm" data-awrite="' + i + '">Draft email</button><button class="btn o sm" data-acopy="' + i + '">Copy</button>' +
      (safeUrl(p.linkedin) ? '<a class="btn x sm" href="' + esc(safeUrl(p.linkedin)) + '" target="_blank" rel="noopener">LinkedIn ↗</a>' : "") + "</div></div>";
    return '<div class="prow"><div class="pwho"><b>' + esc(nm) + "</b>" + (p.title ? ' <span class="mut">' + esc(brief(p.title, 60)) + "</span>" : "") +
      '<div class="mut sm">' + (p.revealed ? "Apollo has no work email" : esc(p.org || "")) + "</div></div>" +
      '<div class="row">' + (!p.revealed ? '<button class="btn o sm" data-areveal="' + i + '">Get email · 1 credit</button>' : "") +
      (p.revealed ? '<button class="btn x sm" data-awrite="' + i + '">Draft</button>' : "") + "</div></div>";
  }

  function searchLinks(l) {
    const n = searchName(l.company), e = encodeURIComponent;
    return [["LinkedIn: recruiters", "https://www.linkedin.com/search/results/people/?keywords=" + e(n + " recruiter")],
      ["LinkedIn: HR and talent", "https://www.linkedin.com/search/results/people/?keywords=" + e(n + " talent acquisition human resources")],
      ["Google: HR leaders", "https://www.google.com/search?q=" + e('"' + n + '" ("talent acquisition" OR recruiter OR "HR director" OR "people") site:linkedin.com/in')],
      ["Google: email format", "https://www.google.com/search?q=" + e('"' + n + '" email format')]]
      .map(([t, u]) => '<a class="btn o sm" href="' + esc(u) + '" target="_blank" rel="noopener">' + t + " ↗</a>").join("");
  }

  function agencyLinks(n) {
    const e = encodeURIComponent;
    return [["LinkedIn: " + n + " recruiters", "https://www.linkedin.com/search/results/people/?keywords=" + e(n + " recruiter")],
      ["LinkedIn: hospitality recruiters there", "https://www.linkedin.com/search/results/people/?keywords=" + e(n + " hospitality recruiter")],
      ["Google: " + n + " on LinkedIn", "https://www.google.com/search?q=" + e('"' + n + '" recruiter site:linkedin.com/in')]]
      .map(([t, u]) => '<a class="btn o sm" href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(t) + " ↗</a>").join("");
  }

  // Agency posts: the recruiter is the contact. Nothing else is searched.
  function agencyReach(l, ct) {
    const k = coInfo(l.company);
    const agName = k.agency ? k.name : (ct && ct.agency) || searchName(l.company);
    const kk = k.agency ? k : { client: "", clientNamed: false };
    let h = '<div class="hd"><h2>Who to contact</h2></div>' +
      '<div class="agency"><div class="agency-hd"><span class="rectag">Recruiter</span> Recruitment agency post</div>' +
      "<p>" + esc(agName) + " posted this job for " + esc(clientPhrase(kk)) + ". There's no hiring company to look up, so no other contacts are searched.</p>" +
      "<p><b>Your contact is the recruiter at " + esc(agName) + ".</b> Find them on LinkedIn, and ask them who the employer is.</p></div>";
    const word = String(agName).toLowerCase().split(/\s+/)[0] || "";
    const R = ((ct && ct.people) || []).map((p, i) => [p, i]).filter(([p]) => /recruit|talent|agency|search|staffing/i.test(p.title + " " + p.org) || (word && String(p.org || "").toLowerCase().includes(word)));
    if (R.length) h += '<h3 class="lbl" style="margin-top:16px">Recruiters already found</h3>' + R.map(([p, i]) => personHTML(p, i)).join("");
    h += '<h3 class="lbl" style="margin-top:16px">Search LinkedIn yourself</h3><div class="row">' + agencyLinks(agName) + "</div>";
    return h;
  }

  function drawReach(id) {
    const j = J(id), l = lead(id), el = $("#sec-reach"); if (!el) return;
    const c = comp(id), ct = j.contacts, a = j.apollo;
    const keepFocus = document.activeElement && document.activeElement.id && el.contains(document.activeElement) ? document.activeElement.id : "";
    const AI = (ct && ct.people) || [], AP = (a && a.people) || [];
    let h;
    if (agencyPost(id)) h = agencyReach(l, ct);
    else {
    h = '<div class="hd"><h2>Who to contact</h2>' + (ct ? '<button class="btn x sm" id="ctRef">Search again</button>' : "") + "</div>";
    if (ct && ct.is_agency) h += '<p class="caveat">Agency post' + (ct.agency ? " (" + esc(ct.agency) + ")" : "") + ": the recruiter can tell you who the employer is.</p>";
    // Found emails first, then everyone else.
    const hits = [], rest = [];
    AI.forEach((p, i) => (p.email ? hits : rest).push(personHTML(p, i)));
    AP.forEach((p, i) => (p.revealed && p.email ? hits : rest).push(apolloRow(p, i)));
    h += hits.join("");
    if (rest.length) h += (hits.length ? '<h3 class="lbl" style="margin-top:14px">More people</h3>' : "") + rest.slice(0, 4).join("") + (rest.length > 4 ? pop(rest.length - 4 + " more", rest.slice(4).join("")) : "");
    if (j.busy.contacts || j.busy.apollo || (j.busy.peek && !ct)) h += '<p class="mut sm" style="margin-top:10px"><span class="spin"></span> ' + (j.busy.contacts ? "Searching the web for the hiring team…" : j.busy.apollo ? "Looking them up in Apollo…" : "Loading…") + "</p>";
    else if (!hits.length && !rest.length) h += j.err.contacts ? errHTML(j.err.contacts, "ctGo") : '<p class="mut sm">No one found yet.</p>' + (!ct ? '<button class="btn o sm" id="ctGo">Search now</button>' : "");
    const extra = [];
    if (ct && ct.email_format && ct.email_format.pattern) extra.push("Email format: " + esc(ct.email_format.pattern) + (ct.email_format.domain ? "@" + esc(ct.email_format.domain.replace(/^@/, "")) : ""));
    if (ct && ct.general_inbox) extra.push("General inbox: " + esc(ct.general_inbox));
    if (ct && (ct.posting_emails || []).length) extra.push("On the posting: " + ct.posting_emails.map(esc).join(", "));
    if (extra.length) h += '<ul class="bul sm" style="margin-top:10px">' + extra.map((x) => "<li>" + x + "</li>").join("") + "</ul>";
    if (AP.some((p) => !p.revealed)) h += '<p class="mut sm" style="margin-top:8px">Last names stay hidden until you get the email. ' + apolloNote() + "</p>";
    h += '<div class="pops">' + (S.apollo && !j.busy.apollo ? apolloHTML(id) : "") + pop("Search LinkedIn yourself", '<div class="row">' + searchLinks(l) + "</div>") + "</div>";
    }

    if (c.open) h += '<div class="blk" id="composer"><h3>Draft email' + (c.person && c.person.name ? " to " + esc(c.person.name) : "") + "</h3>" +
      (j.busy.draft ? '<p class="mut sm"><span class="spin"></span> Drafting…</p>' : "") +
      (j.err.draft ? '<div class="err" style="margin-bottom:10px">' + esc(j.err.draft) + "</div>" : "") +
      '<div class="kv"><div><label class="f" for="cTo">To</label><input type="email" id="cTo" value="' + esc(c.to) + '" placeholder="name@company.com"></div>' +
      '<div><label class="f" for="cSub">Subject</label><input type="text" id="cSub" value="' + esc(c.subject) + '"></div></div>' +
      '<label class="f" for="cBody" style="margin-top:10px">Email</label><textarea id="cBody" rows="10">' + esc(c.body) + "</textarea>" +
      '<div class="row" style="margin-top:10px"><button class="btn" id="cGmail">Open in Gmail</button>' + (AK.config.drafter || AK.mock ? '<button class="btn o" id="cSave">Save to Gmail drafts</button>' : "") +
      '<button class="btn o" id="cCopy">Copy</button><button class="btn x" id="cAi">Redraft</button></div>' +
      '<p class="mut sm" style="margin-top:8px">Nothing is sent from here.</p></div>';
    el.innerHTML = h;

    bindApollo(id);
    const go = $("#ctGo"); if (go) go.onclick = () => runContacts(id, false);
    const rf = $("#ctRef"); if (rf) rf.onclick = () => { if (confirm("Search for contacts again? It uses 1 of today's AI requests.")) runContacts(id, true); };
    $$("[data-write]", el).forEach((b) => (b.onclick = () => {
      const p = ct.people[+b.dataset.write];
      draftFor(id, { name: p.name, title: p.title, org: p.org, email: p.email, recruiter: /recruit|talent|agency/i.test(p.title + " " + p.org) });
    }));
    $$("[data-copyem]", el).forEach((b) => (b.onclick = () => copy(ct.people[+b.dataset.copyem].email, "Email")));
    $$("[data-verify]", el).forEach((b) => (b.onclick = async () => {
      const p = ct.people[+b.dataset.verify]; b.disabled = true; b.innerHTML = '<span class="spin"></span>';
      const r = await call("contacts.verify", { email: p.email });
      if (r.ok) p._verify = r.status; else toast(r.error);
      drawReach(id);
    }));
    if (c.open) {
      const bind = (sel, key) => { $(sel).oninput = (e) => { c[key] = e.target.value; }; };
      bind("#cTo", "to"); bind("#cSub", "subject"); bind("#cBody", "body");
      $("#cAi").disabled = !!j.busy.draft;
      $("#cAi").onclick = () => { if (!c.body.trim() || confirm("Replace this email with a new draft?")) draftFor(id, c.person || {}); };
      const need = () => { if (!c.subject.trim() && !c.body.trim()) { toast("The email is empty."); return false; } return true; };
      $("#cGmail").onclick = () => {
        if (!need()) return;
        window.open("https://mail.google.com/mail/?view=cm&fs=1&tf=1" + (c.to ? "&to=" + encodeURIComponent(c.to) : "") + "&su=" + encodeURIComponent(c.subject) + "&body=" + encodeURIComponent(c.body), "_blank", "noopener");
      };
      $("#cCopy").onclick = () => { if (need()) copy((c.subject ? "Subject: " + c.subject + "\n\n" : "") + c.body, "Email"); };
      const sv = $("#cSave");
      if (sv) sv.onclick = async () => {
        if (!need()) return;
        const w = AK.mock ? null : window.open("", "_blank"); // opened now so the popup is not blocked
        sv.disabled = true; sv.innerHTML = '<span class="spin"></span> Saving';
        const r = await call("draft.stash", { to: c.to, subject: c.subject, body: c.body });
        sv.disabled = false; sv.textContent = "Save to Gmail drafts";
        if (!r.ok) { if (w) w.close(); toast(r.error); return; }
        const url = (AK.config.drafter || "") + "?id=" + r.draftId;
        if (AK.mock) toast("Mock: would open the Gmail drafter");
        else if (w) w.location.href = url; else location.href = url;
      };
    }
    if (keepFocus && $("#" + keepFocus)) $("#" + keepFocus).focus();
  }

  /* One tap on a person: open the email box and have the AI write a first note to them. */
  async function draftFor(id, p) {
    const c = comp(id), j = J(id);
    c.open = true; c.to = p.email || c.to || ""; c.person = { name: p.name || "", title: p.title || "", org: p.org || "" };
    c.kind = p.recruiter === undefined ? c.kind : p.recruiter ? "recruiter" : "hiring_manager";
    j.busy.draft = true; j.err.draft = ""; drawReach(id);
    const cm = $("#composer"); if (cm) cm.scrollIntoView({ behavior: "smooth" });
    const r = await call("ai.outreach", { id, contact: c.person, kind: c.kind });
    j.busy.draft = false;
    if (r.ok) { c.subject = r.subject || c.subject; c.body = r.body || ""; } else j.err.draft = r.error;
    if (onJob(id)) drawReach(id);
  }

  function drawResumeCard(id) {
    const el = $("#sec-resume"); if (!el) return;
    const t = S.tailIndex[id];
    el.innerHTML = "<h2>Your resume for this job</h2><p class=\"mut\">" + (t ? "You have a tailored copy (version " + t.version + ", " + esc(nice((t.updated || "").slice(0, 10))) + ")." : "Start a copy of your base resume for this job, and get AI suggestions you can accept or reject one at a time.") +
      '</p><div class="row"><a class="btn" href="#resume/' + encodeURIComponent(id) + '">Tailor my resume for this job</a></div>';
  }

  /* ================= RESUME STUDIO ================= */
  async function ensureResume(leadId) {
    if (!S.base || (leadId && !(leadId in S.tail) && !S.loadedFor?.[leadId])) {
      const r = await call("resume.get", { leadId: leadId || undefined });
      if (!r.ok) return r;
      if (!S.base || !S.baseDirty) { S.base = AK.R.normalize(r.base); S.baseDraft = AK.R.clone(S.base); }
      S.tailIndex = r.index || S.tailIndex;
      S.loadedFor = S.loadedFor || {};
      if (leadId) { S.loadedFor[leadId] = true; if (r.tailored && !(S.tail[leadId] && S.tail[leadId].dirty)) S.tail[leadId] = { resume: AK.R.normalize(r.tailored.resume), version: r.tailored.version, updated: r.tailored.updated, dirty: false }; }
    }
    return { ok: true };
  }

  async function viewResume(leadId) {
    if (leadId) { S.rlead = leadId; if (S.rmode === "base") S.rmode = "tailor"; }
    const v = $("#view");
    if (!S.base || (S.rlead && !(S.loadedFor || {})[S.rlead])) v.innerHTML = '<div class="card"><div class="skel" style="width:30%"></div><div class="skel"></div><div class="skel"></div><div class="skel" style="width:60%"></div></div>';
    const r = await ensureResume(S.rlead);
    if (!r.ok) { v.innerHTML = '<div class="card"><div class="err">' + esc(r.error) + '</div><p style="margin-top:10px"><button class="btn o sm" id="rRetry">Try again</button></p></div>'; $("#rRetry").onclick = () => viewResume(leadId); return; }
    if (!location.hash.startsWith("#resume")) return;
    drawStudio();
  }

  function leadOptions(sel) {
    return '<option value="">Pick a job…</option>' + S.leads.slice().sort((a, b) => (b.dateFound || "").localeCompare(a.dateFound || "")).map((l) =>
      '<option value="' + esc(l.id) + '"' + (l.id === sel ? " selected" : "") + ">" + (S.tailIndex[l.id] || S.tail[l.id] ? "✎ " : "") + esc(l.role + " · " + l.company) + "</option>").join("");
  }

  function drawStudio() {
    const m = S.rmode;
    let h = '<div class="row" style="margin-bottom:12px"><h1 style="font-size:28px;margin-right:auto">Resume studio</h1></div>' +
      '<div class="rtabs seg" role="tablist">' + [["base", "Base resume"], ["tailor", "Tailor for a job"], ["compare", "Base vs tailored"], ["export", "Edit as PDF & export"]].map(([k2, t]) =>
        '<button role="tab" data-m="' + k2 + '" class="' + (m === k2 ? "on" : "") + '" aria-selected="' + (m === k2) + '">' + t + "</button>").join("") + "</div><div id=\"studio\"></div>";
    $("#view").innerHTML = h;
    $$(".rtabs button").forEach((b) => (b.onclick = () => { S.rmode = b.dataset.m; drawStudio(); }));
    ({ base: drawBase, tailor: drawTailor, compare: drawCompare, export: drawExport })[m]();
  }

  function drawBase() {
    const el = $("#studio");
    el.innerHTML = '<div class="card"><div class="note" style="margin-bottom:12px">This is your master copy. Tailored copies for each job start from it. Saving here changes the "Base Resume" tab in your Sheet (the old version is kept as a hidden backup tab).</div>' +
      '<div id="ed"></div><div class="row savebar"><button class="btn" id="bSave">Save base resume</button><button class="btn o" id="bUndo">Discard changes</button><span class="mut sm" id="bState">' + (S.baseDirty ? "Unsaved changes" : "") + "</span></div></div>";
    AK.R.editor($("#ed"), S.baseDraft, (r) => { S.baseDraft = r; S.baseDirty = true; $("#bState").textContent = "Unsaved changes"; });
    $("#bUndo").onclick = () => { if (!S.baseDirty || confirm("Throw away your unsaved changes to the base resume?")) { S.baseDraft = AK.R.clone(S.base); S.baseDirty = false; drawBase(); } };
    $("#bSave").onclick = async () => {
      if (!S.baseDirty) { toast("No changes to save."); return; }
      if (!confirm("Save these changes to your base resume in the Sheet?")) return;
      const b = $("#bSave"); b.disabled = true; b.innerHTML = '<span class="spin"></span> Saving';
      const r = await call("resume.save", { base: true, resume: S.baseDraft });
      b.disabled = false; b.textContent = "Save base resume";
      if (!r.ok) { toast(r.error); return; }
      S.base = AK.R.normalize(r.base || S.baseDraft); S.baseDraft = AK.R.clone(S.base); S.baseDirty = false;
      $("#bState").textContent = "Saved"; toast("Base resume saved");
    };
  }

  function drawTailor() {
    const el = $("#studio"), id = S.rlead, l = id && lead(id);
    let h = '<div class="card"><label class="f" for="tLead">Which job</label><select id="tLead">' + leadOptions(id) + "</select>";
    if (!l) { el.innerHTML = h + '<p class="mut" style="margin-top:12px">Pick a job to make a tailored copy of your resume for it.</p></div>'; bindLead(); return; }
    const t = S.tail[id];
    if (!t) {
      el.innerHTML = h + '<p style="margin-top:12px">No tailored copy for <b style="font-weight:500">' + esc(l.role) + "</b> at " + esc(l.company) + ' yet.</p><button class="btn" id="tStart">Start from my base resume</button></div>';
      bindLead();
      $("#tStart").onclick = () => { S.tail[id] = { resume: AK.R.clone(S.base), version: 0, dirty: true }; drawTailor(); };
      return;
    }
    const sg = S.sugg[id] || {};
    h += '<p class="mut sm" style="margin-top:8px">' + (t.version ? "Version " + t.version + " saved " + esc(nice((t.updated || "").slice(0, 10))) + "." : "Not saved yet.") + (t.dirty ? " Unsaved changes." : "") + ' <a href="#job/' + encodeURIComponent(id) + '">Back to this job</a></p></div>';
    h += '<div class="card sec"><div class="hd"><h2>AI suggestions</h2>' + (sg.list ? '<button class="btn x sm" id="sgAgain">Get new suggestions</button>' : "") + "</div>";
    if (sg.busy) h += '<p class="mut sm"><span class="spin"></span> Reading the job and your resume. This takes 20–60 seconds.</p><div class="skel"></div><div class="skel" style="width:70%"></div>';
    else if (sg.err) h += errHTML(sg.err, "sgGo");
    else if (!sg.list) h += '<p class="mut">Suggestions rephrase, reorder and emphasize what is already in your resume. They never add experience. Accept or reject each one.</p><div class="row"><button class="btn a" id="sgGo">Get AI suggestions</button>' + aiNote() + "</div>";
    else {
      h += sg.list.length ? sg.list.map((s, i) => {
        const cur = AK.R.currentOf(t.resume, s);
        const nn = AK.R.newNumbers(S.base, s.after);
        const label = s.section === "bullet" ? "Bullet" : s.section === "skills" ? "Skills order" : s.section === "headline" ? "Banner line" : "Summary";
        return '<div class="sugg' + (s._done ? " done" : "") + '"><div class="row" style="gap:6px"><span class="tag">' + label + "</span>" + (s._done ? '<span class="tag ' + (s._done === "accepted" ? "ok" : "") + '">' + s._done + "</span>" : "") +
          (nn.length ? '<span class="tag guess">New number: ' + esc(nn.join(", ")) + ". Is it true?</span>" : "") + (cur === null ? '<span class="tag guess">That line moved</span>' : "") + "</div>" +
          '<div class="diff" style="margin-top:8px">' + (s.section === "skills" ? skillsOrder(cur || s.before, s.after) : AK.R.diff(cur === null ? s.before : cur, s.after)) + '</div><div class="why">' + esc(s.why) + "</div>" +
          (s._done ? "" : '<div class="row" style="margin-top:8px"><button class="btn sm" data-acc="' + i + '">Accept</button><button class="btn o sm" data-rej="' + i + '">Reject</button></div>') + "</div>";
      }).join("") : '<p class="mut">No changes suggested.</p>';
      if ((sg.gaps || []).length) h += '<div class="blk"><h3>Gaps to know about (not added to your resume)</h3><ul class="clean">' + sg.gaps.map((g) => "<li>" + esc(g) + "</li>").join("") + "</ul></div>";
    }
    h += "</div>";
    h += '<div class="card sec"><h2>Your tailored copy</h2><div id="ed"></div><div class="row savebar">' +
      '<button class="btn" id="tSave">Save this version</button><button class="btn o" id="tCompare">Compare with base</button><button class="btn o" id="tExport">Edit it as a PDF</button></div></div>';
    el.innerHTML = h;
    bindLead();
    AK.R.editor($("#ed"), t.resume, (r) => { t.resume = r; t.dirty = true; });
    const getS = async () => {
      S.sugg[id] = { busy: true }; drawTailor();
      const r = await call("ai.tailor", { id, resume: t.resume });
      S.sugg[id] = r.ok ? { list: r.suggestions || [], gaps: r.gaps || [] } : { err: r.error };
      if (location.hash.startsWith("#resume") && S.rmode === "tailor" && S.rlead === id) drawTailor();
    };
    ["#sgGo", "#sgAgain"].forEach((s) => { const b = $(s); if (b) b.onclick = getS; });
    $$("[data-acc]").forEach((b) => (b.onclick = () => {
      const s = sg.list[+b.dataset.acc]; const out = AK.R.apply(t.resume, s);
      if (out.error) { toast(out.error); return; }
      t.resume = out.r; t.dirty = true; s._done = "accepted"; drawTailor();
    }));
    $$("[data-rej]").forEach((b) => (b.onclick = () => { sg.list[+b.dataset.rej]._done = "rejected"; drawTailor(); }));
    $("#tSave").onclick = async () => {
      const b = $("#tSave"); b.disabled = true; b.innerHTML = '<span class="spin"></span> Saving';
      const r = await call("resume.save", { leadId: id, resume: t.resume });
      b.disabled = false; b.textContent = "Save this version";
      if (!r.ok) { toast(r.error); return; }
      Object.assign(t, { version: r.tailored.version, updated: r.tailored.updated, dirty: false });
      S.tailIndex[id] = { version: t.version, updated: t.updated };
      toast("Saved version " + t.version); drawTailor();
    };
    $("#tCompare").onclick = () => { S.rmode = "compare"; drawStudio(); };
    $("#tExport").onclick = () => { S.rmode = "export"; S.exportWhich = id; S.pageEdit = true; drawStudio(); };
  }

  // A skills reorder reads better as the new numbered order, with moved skills marked.
  function skillsOrder(before, after) {
    const A = String(before).split(/\s*·\s*/).filter(Boolean), B = String(after).split(/\s*·\s*/).filter(Boolean);
    const dropped = A.filter((x) => B.indexOf(x) < 0), added = B.filter((x) => A.indexOf(x) < 0);
    return '<ol class="clean" style="padding-left:22px">' + B.map((x, i) => "<li>" + (A.indexOf(x) !== i ? "<ins>" + esc(x) + "</ins>" : esc(x)) + (added.indexOf(x) >= 0 ? ' <span class="tag guess">new wording</span>' : "") + "</li>").join("") + "</ol>" +
      (dropped.length ? '<div class="sm">Dropped: <del>' + dropped.map(esc).join("</del>, <del>") + "</del></div>" : "");
  }

  function bindLead() {
    const s = $("#tLead");
    if (s) s.onchange = async (e) => {
      S.rlead = e.target.value;
      if (S.rlead) history.replaceState(null, "", "#resume/" + encodeURIComponent(S.rlead));
      lastRoute = "resume/" + S.rlead;
      await viewResume(S.rlead);
    };
  }

  function drawCompare() {
    const el = $("#studio"), id = S.rlead, t = id && S.tail[id];
    let h = '<div class="card" style="margin-bottom:12px"><label class="f" for="tLead">Which job</label><select id="tLead">' + leadOptions(id) + "</select></div>";
    if (!t) { el.innerHTML = h + '<div class="card empty">Pick a job that has a tailored copy (marked ✎), or start one under "Tailor for a job".</div>'; bindLead(); return; }
    el.innerHTML = h + AK.R.compareHTML(S.base, t.resume);
    bindLead();
  }

  // From a job page: straight to the tailored copy, or to editing it on the page.
  function openResume(id, page) {
    if (page) { S.rmode = "export"; S.exportWhich = id; S.pageEdit = true; }
    else S.rmode = "tailor";
  }

  function drawExport() {
    const el = $("#studio");
    const which = S.exportWhich !== undefined ? S.exportWhich : S.rlead && S.tail[S.rlead] ? S.rlead : "";
    S.exportWhich = which;
    const t = which && S.tail[which];
    const opts = '<option value="">Base resume</option>' + Object.keys(S.tail).filter((id) => lead(id)).map((id) => '<option value="' + esc(id) + '"' + (id === which ? " selected" : "") + ">Tailored: " + esc(lead(id).role + " · " + lead(id).company) + (S.tail[id].dirty ? " (unsaved)" : "") + "</option>").join("");
    const cur = () => (t ? t.resume : S.baseDraft || S.base);
    const isDirty = () => (t ? t.dirty : S.baseDirty);
    const ed = !!S.pageEdit;
    el.innerHTML = '<div class="card"><div class="kv"><div><label class="f" for="xWhich">Version</label><select id="xWhich">' + opts + "</select></div>" +
      '<div class="row" style="align-items:flex-end"><button class="btn' + (ed ? " o" : "") + '" id="xEdit">' + (ed ? "Done editing" : "Edit on the page") + '</button><button class="btn' + (ed ? "" : " o") + '" id="xPrint">Print / Save as PDF</button><button class="btn o" id="xText">Copy as plain text</button></div></div>' +
      (ed ? '<div class="pebar"><button class="btn" id="xSave">' + (t ? "Save this version" : "Save base resume") + '</button><span class="mut sm" id="xState">' + (isDirty() ? "Unsaved changes" : "") + "</span></div>" +
        '<p class="mut sm" style="margin-top:8px">Click any line on the page and type. <b style="font-weight:500">Enter</b> starts a new bullet, <b style="font-weight:500">Backspace</b> on an empty bullet removes it, and the red ✕ beside a line removes it too. The red dashed line shows about where page 2 starts.' +
        (t ? "" : " You are editing your base resume, which every new tailored copy starts from.") + "</p>"
        : '<p class="mut sm" style="margin-top:10px">In the print window, choose <b style="font-weight:500">Save as PDF</b>, paper size <b style="font-weight:500">Letter</b>, and turn off <b style="font-weight:500">Headers and footers</b>. Keep <b style="font-weight:500">Background graphics</b> on so the colored bands print. On iPhone: Share → Print, then pinch out on the preview to save a PDF.</p>') +
      '</div><div class="paper sec" id="paper"><div id="pv"></div></div>';
    const refit = () => { fitPaper(); if (ed) pageLines(); };
    if (ed) AK.R.pageEditor($("#pv"), cur(), (nr) => {
      if (t) { t.resume = nr; t.dirty = true; } else { S.baseDraft = nr; S.baseDirty = true; }
      $("#xState").textContent = "Unsaved changes"; refit();
    }, refit);
    else { $("#pv").innerHTML = AK.R.printHTML(cur()); refit(); }
    $("#xWhich").onchange = (e) => { S.exportWhich = e.target.value; drawExport(); };
    $("#xEdit").onclick = () => { S.pageEdit = !ed; drawExport(); };
    $("#xText").onclick = () => copy(AK.R.text(cur()), "Plain-text resume");
    $("#xPrint").onclick = () => {
      const r = cur();
      $("#printRoot").innerHTML = AK.R.printHTML(r);
      const old = document.title, l = which && lead(which);
      document.title = ((r.header && r.header.name) || "Resume") + " Resume" + (l ? " - " + searchName(l.company) : "");
      const done = () => { document.title = old; window.removeEventListener("afterprint", done); };
      window.addEventListener("afterprint", done);
      window.print();
      setTimeout(done, 1500);
    };
    const sv = $("#xSave");
    if (sv) sv.onclick = async () => {
      if (!isDirty()) { toast("No changes to save."); return; }
      if (!t && !confirm("Save these changes to your base resume in the Sheet?")) return;
      sv.disabled = true; sv.innerHTML = '<span class="spin"></span> Saving';
      const r = t ? await call("resume.save", { leadId: which, resume: t.resume }) : await call("resume.save", { base: true, resume: S.baseDraft });
      sv.disabled = false; sv.textContent = t ? "Save this version" : "Save base resume";
      if (!r.ok) { toast(r.error); return; }
      if (t) {
        Object.assign(t, { version: r.tailored.version, updated: r.tailored.updated, dirty: false });
        S.tailIndex[which] = { version: t.version, updated: t.updated };
        toast("Saved version " + t.version);
      } else {
        S.base = AK.R.normalize(r.base || S.baseDraft); S.baseDraft = AK.R.clone(S.base); S.baseDirty = false;
        toast("Base resume saved");
      }
      $("#xState").textContent = "Saved";
    };
  }

  // Dashed lines where printed pages break, roughly: Letter paper less the print margins.
  function pageLines() {
    const rz = $("#pv .rz"); if (!rz) return;
    $$(".pe-pg", rz).forEach((x) => x.remove());
    const IN = 96, first = 0.35 * IN, page = 10.3 * IN;
    for (let n = 2, y = first + page; y < rz.offsetHeight - 8; n++, y += page) {
      const d = document.createElement("div"); d.className = "pe-pg"; d.style.top = y + "px";
      d.innerHTML = "<span>Page " + n + " starts about here</span>"; rz.appendChild(d);
    }
  }

  function fitPaper() {
    const p = $("#paper"), rz = p && $(".rz", p); if (!rz) return;
    const s = Math.min(1, (p.clientWidth - 2) / rz.offsetWidth);
    rz.style.transform = "scale(" + s + ")";
    $("#pv").style.height = rz.offsetHeight * s + "px";
  }
  window.addEventListener("resize", () => { if ($("#paper")) fitPaper(); });

  boot();
})();
