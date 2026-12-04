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
    tail: {}, tailIndex: {}, rmode: "base", rlead: "", sugg: {}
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

  let toastT;
  function toast(m, ms) {
    const t = $("#toast"); t.textContent = m; t.classList.remove("hide");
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
    return true;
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
    const nLow = S.leads.filter((l) => l.list === "low").length;
    const L = inList();
    const wk = L.filter(isNew).length;
    const paid = L.map((l) => parsePay(l.pay)).filter(Boolean);
    const range = paid.length ? k(Math.min.apply(null, paid.map((p) => p.lo))) + "–" + k(Math.max.apply(null, paid.map((p) => p.hi))) : "";
    let h = '<div class="lists" role="tablist">' + [["main", "Main list", S.leads.length - nLow], ["low", "Under $90K", nLow]].map(([v, t, n]) =>
      '<button role="tab" aria-selected="' + (S.f.list === v) + '" data-list="' + v + '">' + t + " <span>" + n + "</span></button>").join("") + "</div>";
    h += '<p class="sum"><b>' + L.length + " jobs</b>" + (wk ? " · " + wk + " new since yesterday" : "") + (range ? " · pay " + range : "") + "</p>";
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
    drawList();
  }

  const inList = () => S.leads.filter((l) => (l.list === "low" ? "low" : "main") === S.f.list);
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
    $("#list").innerHTML = !all.length ? '<div class="card empty" style="grid-column:1/-1">' + (S.f.list === "low" ? "Nothing here yet. The nightly search puts good-fit roles that pay under $90K here, apart from the main list." : "No leads yet. The nightly search adds new ones around 5:46 PM.") + "</div>"
      : !L.length ? '<div class="card empty" style="grid-column:1/-1">Nothing matches those filters. <button class="link" id="clr2">Clear filters</button></div>'
      : L.map(card).join("");
    const c2 = $("#clr2"); if (c2) c2.onclick = () => { S.f = { fit: "", newOnly: false, q: "", sort: S.f.sort, list: S.f.list }; viewJobs(); };
  }

  function card(l) {
    const what = String(l.what || "").split(/(?<=\.)\s/)[0];
    return '<a class="lead" href="#job/' + encodeURIComponent(l.id) + '"><div class="row" style="gap:6px">' +
      '<span class="pill ' + fitCls(l.fit) + '">' + esc(l.fit || "Fit?") + "</span>" + (isNew(l) ? '<span class="pill new">New</span>' : "") + "</div>" +
      "<h3>" + esc(l.role) + '</h3><div class="co">' + esc(l.company) + "</div>" +
      '<div class="pay">' + esc(l.pay || "Pay not listed") + "</div>" +
      '<div class="meta"><span>' + esc(l.location) + "</span><span>" + esc(found(l.dateFound)) + "</span></div>" +
      (what ? '<p class="what">' + esc(what) + "</p>" : "") + "</a>";
  }

  /* ================= ONE JOB: its dashboard ================= */
  async function viewJob(id) {
    const l = lead(id);
    if (!l) { $("#view").innerHTML = '<a class="back" href="#jobs">← All jobs</a><div class="card empty">This job is not in your list anymore. It may have been removed from the Sheet.</div>'; return; }
    const j = J(id);
    let h = '<a class="back" href="#jobs">← All jobs</a>';
    h += '<section class="card hero" id="hero"></section>';
    h += '<section class="card sec"><h2>The posting</h2><div class="kv">' +
      '<div><div class="blk" style="margin-top:0"><h3>What the role is</h3><p>' + esc(l.what || "No description yet.") + "</p></div></div>" +
      '<div><div class="blk" style="margin-top:0"><h3>How it could work for you</h3><p>' + esc(l.how || "—") + "</p></div></div></div>" +
      (l.notes ? '<div class="blk"><h3>Notes from the nightly search</h3><p>' + esc(l.notes) + "</p></div>" : "") +
      (safeUrl(l.link) ? '<p style="margin-top:12px"><a class="btn o sm" href="' + esc(safeUrl(l.link)) + '" target="_blank" rel="noopener">Open the posting ↗</a></p>' : '<p class="mut sm">No posting link in the Sheet.</p>') + "</section>";
    h += '<section class="card sec" id="sec-read"></section>';
    h += '<section class="card sec" id="sec-company"></section>';
    h += '<section class="card sec" id="sec-commute"></section>';
    h += '<section class="card sec" id="sec-reach"></section>';
    h += '<section class="card sec" id="sec-resume"></section>';
    $("#view").innerHTML = h;
    drawHero(id); drawRead(id); drawCompany(id); drawCommute(id); drawReach(id); drawResumeCard(id);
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

  /* Research: every step at once. Each is its own request, so none hits Apps Script's time limit.
     Apollo goes last because it looks in the companies the contact search identified. */
  const digging = (j) => !!(j.busy.read || j.busy.company || j.busy.contacts || j.busy.apollo || j.busy.commute);
  function digMissing(id) {
    const j = J(id);
    return { read: !j.read, company: !j.company, contacts: !j.contacts, apollo: S.apollo && !j.apollo, commute: !j.commute };
  }
  async function runDig(id) {
    const j = J(id), m = digMissing(id);
    if (m.read && !j.err.read) runRead(id, false);
    if (m.company && !j.err.company) runCompany(id, false);
    if (m.commute && !j.busy.commute && !j.err.commute) runCommute(id, false);
    if (m.contacts && !j.err.contacts) await runContacts(id, false);
    if (S.apollo && !J(id).apollo && !J(id).needDomain && !J(id).err.apollo) runApollo(id, false, "");
    drawHero(id);
  }
  const onJob = (id) => location.hash === "#job/" + encodeURIComponent(id) && $("#hero");

  function drawHero(id) {
    const l = lead(id), j = J(id), el = $("#hero"); if (!el) return;
    const c = j.commute, rd = j.read;
    const fact = (t, v) => '<div class="fact"><small>' + t + "</small><b>" + v + "</b></div>";
    el.innerHTML = '<div class="row" style="gap:6px"><span class="pill ' + fitCls(l.fit) + '">' + esc(l.fit) + "</span>" +
      (isNew(l) ? '<span class="pill new">New</span>' : "") + (l.list === "low" ? '<span class="pill">Under $90K list</span>' : "") + "</div><h1>" + esc(l.role) + '</h1><div class="co">' + esc(l.company) + "</div>" +
      '<div class="facts">' + fact("Pay", esc(l.pay || "Not listed")) + fact("Location", esc(l.location || "—")) +
      fact("Drive at rush hour", c && c.remote ? "Remote" : c && c.driveAm ? esc(c.driveAm + " min") : j.busy.commute ? '<span class="spin"></span>' : "—") +
      fact("Fit score", rd ? esc(rd.fit_score + " / 10") : j.busy.read ? '<span class="spin"></span>' : "—") + "</div>" +
      (safeUrl(l.link) ? '<div class="row" style="margin-top:14px"><a class="btn o" href="' + esc(safeUrl(l.link)) + '" target="_blank" rel="noopener">Open the posting ↗</a></div>' : "") +
      (digging(j) || j.busy.peek ? '<p class="mut sm" style="margin:10px 0 0"><span class="spin"></span> Researching this job: the fit read, the company and its reviews, and who is hiring. Sections fill in as they finish.</p>' : "");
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
    if (j.busy.read) { el.innerHTML = loadingHTML("AI read", "Reading the posting against your resume. This takes 20–60 seconds."); return; }
    if (j.busy.peek && !j.read) { el.innerHTML = loadingHTML("AI read", "Checking for an earlier read…"); return; }
    const r = j.read;
    if (!r) {
      el.innerHTML = "<h2>AI read</h2>" + (j.err.read ? errHTML(j.err.read, "readRetry") :
        '<p class="mut">A straight read on this job: fit score, what to lead with, gaps and how to handle them, interview questions, and whether to apply now.</p><div class="row"><button class="btn a" id="readGo">Get the AI read</button>' + aiNote() + "</div>");
      const b = $("#readGo") || $("#readRetry"); if (b) b.onclick = () => runRead(id, false);
      return;
    }
    const n = Number(r.fit_score) || 0;
    const cls = n >= 8 ? "hi" : n >= 6 ? "" : n >= 4 ? "lo" : "vlo";
    const cav = (r.caveats || []).slice();
    if (r.fetched === false && !cav.some((c) => /fetch|read|post/i.test(c))) cav.unshift("The posting page could not be read, so this is based on the details in your Sheet.");
    const ns = r.next_steps || {};
    let h = '<div class="hd"><h2>AI read</h2>' + stamp(r.generated) + '<button class="btn x sm" id="readRef">Refresh</button></div>';
    if (cav.length) h += '<div class="note" style="margin-bottom:12px">' + cav.map(esc).join("<br>") + "</div>";
    h += '<div class="score"><div class="n ' + cls + '">' + esc(n || "?") + '</div><div><div class="kick">Fit score out of 10</div><b style="font-weight:500;color:var(--ink)">' + esc(r.verdict) + "</b></div></div>";
    if ((r.lead_with || []).length) h += '<div class="blk"><h3>Lead with</h3><ul class="clean">' + r.lead_with.map((x) => "<li>" + esc(x) + "</li>").join("") + "</ul></div>";
    if ((r.gaps || []).length) h += '<div class="blk"><h3>Gaps and how to handle them</h3>' + r.gaps.map((g) => '<div class="qa"><b>' + esc(g.gap) + "</b><br>" + esc(g.how_to_address) + "</div>").join("") + "</div>";
    if ((r.resume_tweaks || []).length) h += '<div class="blk"><h3>Resume tweaks for this job</h3><ul class="clean">' + r.resume_tweaks.map((x) => "<li>" + esc(x) + "</li>").join("") +
      '</ul><p style="margin-top:8px"><a class="btn o sm" href="#resume/' + encodeURIComponent(id) + '">Tailor my resume for this job →</a></p></div>';
    if (r.outreach_angle) h += '<div class="blk"><h3>Cover letter or outreach angle</h3><p>' + esc(r.outreach_angle) + '</p><div class="row"><button class="btn o sm" id="angleCopy">Copy</button><button class="btn o sm" id="angleUse">Use in an email</button></div></div>';
    if ((r.interview_questions || []).length) h += '<div class="blk"><h3>Likely interview questions</h3>' + r.interview_questions.map((q) => '<div class="qa"><b>' + esc(q.question) + '</b><br><span class="mut">Your story:</span> ' + esc(q.story) + "</div>").join("") + "</div>";
    h += '<div class="blk"><h3>Next steps</h3><p><span class="pill ' + (/skip/i.test(ns.decision) ? "st-pass" : /now/i.test(ns.decision) ? "st-interviewing" : "st-applied") + '">' + esc(ns.decision || "—") + "</span> " + esc(ns.why || "") + "</p>" +
      (ns.posting_check ? "<p><b style=\"font-weight:500\">Is it still open?</b> " + esc(ns.posting_check) + "</p>" : "") +
      (ns.who_to_contact ? "<p><b style=\"font-weight:500\">Who to contact:</b> " + esc(ns.who_to_contact) + "</p>" : "") + "</div>";
    el.innerHTML = h;
    $("#readRef").onclick = () => { if (confirm("Get a fresh AI read? It uses 1 of today's AI requests.")) runRead(id, true); };
    const ac = $("#angleCopy"); if (ac) ac.onclick = () => copy(r.outreach_angle, "Angle");
    const au = $("#angleUse"); if (au) au.onclick = () => { const c = comp(id); c.body = r.outreach_angle; drawReach(id); $("#sec-reach").scrollIntoView({ behavior: "smooth" }); };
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
    if (j.busy.company) { el.innerHTML = loadingHTML("The company", "Searching the web: news, employee reviews, red flags. This takes 30–90 seconds."); return; }
    if (j.busy.peek && !j.company) { el.innerHTML = loadingHTML("The company", "Checking for an earlier read…"); return; }
    const c = j.company;
    if (!c) {
      el.innerHTML = "<h2>The company</h2>" + (j.err.company ? errHTML(j.err.company, "coRetry") :
        '<p class="mut">What the company is, recent news, what employees say on Glassdoor, Indeed and Reddit, any red flags, and questions worth asking. Every point links to where it came from.</p><div class="row"><button class="btn a" id="coGo">Research the company</button>' + aiNote() + "</div>") +
        '<div class="blk"><h3>Look it up yourself</h3><div class="row">' + reviewLinks(l) + "</div></div>";
      const b = $("#coGo") || $("#coRetry"); if (b) b.onclick = () => runCompany(id, false);
      return;
    }
    const th = c.employee_themes || {};
    let h = '<div class="hd"><h2>' + esc(c.company || "The company") + "</h2>" + stamp(c.generated) + '<button class="btn x sm" id="coRef">Refresh</button></div>';
    if (c.bottom_line) h += '<p style="font-weight:400;color:var(--ink)">' + esc(c.bottom_line) + "</p>";
    if (c.is_agency_post || c.agency_note) h += '<div class="note" style="margin-bottom:10px">' + esc(c.agency_note || "This is an agency posting; the employer is not named. Ask the recruiter which company it is.") + "</div>";
    if (c.overview) h += "<p>" + esc(c.overview) + "</p>";
    const facts = [["Size", c.size], ["Locations", c.locations], ["Ownership", c.ownership], ["Likely office", c.likely_office && c.likely_office.address ? c.likely_office.address + " (" + c.likely_office.confidence + " confidence)" : ""]].filter((x) => x[1]);
    if (facts.length) h += '<div class="facts">' + facts.map(([t, v]) => '<div class="fact"><small>' + t + "</small><b>" + esc(v) + "</b></div>").join("") + "</div>";
    h += '<div class="blk"><h3>What employees say</h3>' + ((c.ratings || []).length ? '<div class="row">' + c.ratings.map((r) => '<span class="pill">' + esc(r.site) + ": " + esc(r.rating) + (r.reviews ? " · " + esc(r.reviews) : "") + (safeUrl(r.url) ? ' <a href="' + esc(safeUrl(r.url)) + '" target="_blank" rel="noopener" aria-label="Open">↗</a>' : "") + "</span>").join("") + "</div>" : '<p class="mut sm">No ratings found in the search.</p>');
    if ((th.pros || []).length || (th.cons || []).length) h += '<div class="kv" style="margin-top:10px"><div><b style="font-weight:500;color:var(--ok)">Good</b><ul class="clean">' + (th.pros || []).map((x) => "<li>" + esc(x) + "</li>").join("") +
      '</ul></div><div><b style="font-weight:500;color:var(--bad)">Not so good</b><ul class="clean">' + (th.cons || []).map((x) => "<li>" + esc(x) + "</li>").join("") + "</ul></div></div>";
    h += "</div>";
    h += '<div class="blk"><h3>Red flags</h3>' + ((c.red_flags || []).length ? c.red_flags.map((f) => '<div class="flag"><b style="font-weight:500">' + esc(f.issue) + "</b> " + esc(f.detail) + " " + ext(f.url, "source") + "</div>").join("") : '<p class="mut sm">None found in what was searched. That is not a guarantee: skim the reviews yourself.</p>') + "</div>";
    if ((c.news || []).length) h += '<div class="blk"><h3>Recent news</h3><ul class="clean">' + c.news.map((n) => "<li>" + (n.date ? '<span class="mut">' + esc(n.date) + "</span> " : "") + ext(n.url, n.headline) + "</li>").join("") + "</ul></div>";
    if (c.people_team) h += '<div class="blk"><h3>HR and people team</h3><p>' + esc(c.people_team) + "</p></div>";
    if ((c.questions_to_ask || []).length) h += '<div class="blk"><h3>Questions worth asking them</h3><ul class="clean">' + c.questions_to_ask.map((x) => "<li>" + esc(x) + "</li>").join("") + "</ul></div>";
    h += '<div class="blk"><h3>Read more</h3><div class="row">' + reviewLinks(l) + "</div></div>";
    if ((c.sources || []).length) h += '<details class="blk src"><summary class="mut sm">Sources (' + c.sources.length + ")</summary><ul class=\"clean sm\">" + c.sources.map((s) => "<li>" + ext(s.url, s.title || s.url) + "</li>").join("") + "</ul></details>";
    h += '<p class="mut sm" style="margin-top:10px">Summaries of public pages found by search. Open the sources before relying on any one point.</p>';
    el.innerHTML = h;
    $("#coRef").onclick = () => { if (confirm("Research the company again? It uses 1 of today's AI requests.")) runCompany(id, true); };
  }

  /* ---------- commute ---------- */
  async function runCommute(id, refresh) {
    const j = J(id); j.busy.commute = true; j.err.commute = ""; drawCommute(id); drawHero(id);
    const r = await call("commute", { id, refresh });
    j.busy.commute = false;
    if (r.ok) j.commute = r.commute; else j.err.commute = r.error;
    if (onJob(id)) { drawCommute(id); drawHero(id); }
  }

  function drawCommute(id) {
    const j = J(id), el = $("#sec-commute"); if (!el) return;
    if (j.busy.commute) { el.innerHTML = loadingHTML("Getting there", "Mapping the drive from home…"); return; }
    const c = j.commute;
    if (!c) {
      el.innerHTML = "<h2>Getting there</h2>" + (j.err.commute ? errHTML(j.err.commute, "cmRetry") : '<p class="mut">No commute yet.</p><button class="btn o sm" id="cmRetry">Map the commute</button>');
      $("#cmRetry").onclick = () => runCommute(id, true);
      return;
    }
    if (c.remote) { el.innerHTML = '<h2>Getting there</h2><p>Remote role: no commute.</p>'; return; }
    const tone = c.driveAm <= 30 ? ["Easy commute", "var(--ok)"] : c.driveAm <= 50 ? ["Manageable commute", "var(--warn)"] : ["Long commute", "var(--bad)"];
    const t = (label, v, sub) => '<div class="fact"><small>' + label + "</small><b>" + (v ? esc(v + " min") : "—") + "</b>" + (sub ? '<div class="mut" style="font-size:12px">' + esc(sub) + "</div>" : "") + "</div>";
    let h = '<div class="hd"><h2>Getting there</h2>' + stamp(c.generated) + '<button class="btn x sm" id="cmRef">Refresh</button></div>';
    h += '<p><b style="font-weight:500;color:' + tone[1] + '">' + tone[0] + "</b>: " + esc(c.miles + " miles from " + (c.homeLabel || "home")) + (c.route ? ", " + esc(c.route) : "") + ".</p>";
    h += c.map ? '<img class="map" src="' + c.map + '" alt="Map of the drive from home to ' + esc(c.destLabel) + '">' : "";
    h += '<div class="times">' + t("Morning rush", c.driveAm, "leaving 8:30 AM") + t("Evening rush", c.drivePm, "leaving 5:30 PM") + t("Off-peak", c.driveOff, "midday") + t("Transit", c.transit, c.transit ? "leaving 8:00 AM" : "no route found") + "</div>";
    if (c.place && c.place.rating) h += '<p class="sm"><b style="font-weight:500">' + esc(c.place.name) + "</b> on Google: " + esc(c.place.rating) + " ★ (" + esc(Number(c.place.ratings || 0).toLocaleString()) + " reviews)" + (safeUrl(c.place.mapsUrl) ? ' <a href="' + esc(safeUrl(c.place.mapsUrl)) + '" target="_blank" rel="noopener">View ↗</a>' : "") + "</p>";
    h += '<p class="mut sm">To: ' + esc(c.destLabel) + ". Based on the " + esc(c.destSource || "listing") + ". Weekday traffic estimates from " + esc(c.engine || "Google Maps") + ".</p>";
    h += '<div class="row"><a class="btn o sm" href="' + esc(safeUrl(c.directions)) + '" target="_blank" rel="noopener">Open in Google Maps ↗</a></div>';
    el.innerHTML = h;
    $("#cmRef").onclick = () => runCommute(id, true);
  }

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
    if (onJob(id)) { drawReach(id); drawHero(id); }
  }
  const apolloNote = () => (S.apolloLeft === undefined || S.apolloLeft === null ? "" : '<span class="mut sm">' + S.apolloLeft + " Apollo credits left today</span>");

  function apolloHTML(id) {
    const j = J(id), a = j.apollo;
    let h = '<div class="blk" id="apollo"><div class="hd"><h3 style="margin:0">From Apollo</h3>' + (a ? stamp(a.generated) + '<button class="btn x sm" id="apRef">Look again</button>' : "") + "</div>";
    if (j.busy.apollo) return h + '<p class="mut sm"><span class="spin"></span> Looking up the company and its HR and recruiting people…</p></div>';
    if (j.err.apollo) return h + errHTML(j.err.apollo, "apRetry") + "</div>";
    const domainForm = (msg) => '<p class="mut sm">' + msg + '</p><div class="row"><input type="text" id="apDomain" placeholder="company.com" style="max-width:220px" aria-label="Company website">' +
      '<button class="btn o sm" id="apGo">Look up in Apollo</button></div>';
    if (!a) return h + (j.needDomain ? domainForm("Apollo needs the company's website. Type it here (for an agency post, the agency's), or run the contact search first.")
      : '<p class="mut sm">Look up the company and its recruiters and HR people in Apollo. The search is free.</p><div class="row"><button class="btn o sm" id="apGo">Look up in Apollo</button></div>') + "</div>";
    (a.orgs || []).forEach((o) => {
      if (o.notFound) { h += '<p class="mut sm">' + esc(o.domain) + ": no company profile in Apollo.</p>"; return; }
      const bits = [o.employees && Number(o.employees).toLocaleString() + " employees", o.industry, [o.city, o.state].filter(Boolean).join(", "), o.founded && "founded " + o.founded].filter(Boolean);
      h += '<div class="person"><b>' + esc(o.name || o.domain) + "</b>" + (o.role === "agency" ? ' <span class="tag">Agency</span>' : "") + '<div class="mut sm">' + esc(bits.join(" · ")) + "</div>" +
        (o.about ? '<div class="sm" style="margin-top:4px">' + esc(o.about) + "</div>" : "") + '<div class="row" style="margin-top:6px">' +
        (safeUrl(o.website) ? '<a class="btn x sm" href="' + esc(safeUrl(o.website)) + '" target="_blank" rel="noopener">Website ↗</a>' : "") +
        (safeUrl(o.linkedin) ? '<a class="btn x sm" href="' + esc(safeUrl(o.linkedin)) + '" target="_blank" rel="noopener">LinkedIn ↗</a>' : "") + "</div></div>";
    });
    const P = a.people || [];
    h += P.length ? P.map((p, i) => {
      const nm = p.revealed ? p.name : [p.first, p.last].filter(Boolean).join(" ");
      const st = p.revealed ? (p.email ? '<div class="em"><span style="word-break:break-all">' + esc(p.email) + '</span><span class="tag ' + (p.emailStatus === "verified" ? "ok" : "guess") + '">Apollo: ' + esc(p.emailStatus) + "</span></div>" : '<div class="mut sm" style="margin-top:4px">Apollo has no work email for this person.</div>') : "";
      return '<div class="person"><b>' + esc(nm) + "</b>" + (p.title ? ", " + esc(p.title) : "") + '<div class="mut sm">' + esc(p.org) + (p.role === "agency" ? " (agency)" : "") + (p.city ? " · " + esc(p.city) : "") + "</div>" + st +
        '<div class="row" style="margin-top:8px">' +
        (!p.revealed ? '<button class="btn o sm" data-areveal="' + i + '"' + (p.hasEmail ? "" : ' title="Apollo may not have an email for this person"') + ">Get email · 1 credit</button>" : "") +
        (p.revealed ? '<button class="btn sm" data-awrite="' + i + '">Draft email</button>' : "") +
        (p.email ? '<button class="btn o sm" data-acopy="' + i + '">Copy email</button>' : "") +
        (safeUrl(p.linkedin) ? '<a class="btn o sm" href="' + esc(safeUrl(p.linkedin)) + '" target="_blank" rel="noopener">LinkedIn ↗</a>' : "") + "</div></div>";
    }).join("") : '<p class="mut sm">Apollo has no recruiting or HR people listed at ' + esc((a.orgs || []).map((o) => o.domain).join(" or ")) + ".</p>";
    h += '<p class="mut sm" style="margin-top:6px">Last names stay hidden until you get the email. ' + apolloNote() + "</p>";
    if (!j.needDomain) h += '<details class="sm"><summary class="mut">Wrong company?</summary>' + domainForm("Type the right website and look again.") + "</details>";
    return h + "</div>";
  }

  function bindApollo(id) {
    const j = J(id), c = comp(id), el = $("#apollo"); if (!el) return;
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
    const tag = p.email_status === "listed" ? '<span class="tag ok">Published</span>' : p.email_status === "pattern_guess" ? '<span class="tag guess">Pattern guess: verify</span>' : "";
    const v = p._verify ? '<span class="tag ' + (p._verify === "valid" ? "ok" : "guess") + '">Checked: ' + esc(p._verify) + "</span>" : "";
    return '<div class="person"><b>' + esc(p.name) + "</b>" + (p.title ? ", " + esc(p.title) : "") + (p.org ? '<div class="mut sm">' + esc(p.org) + "</div>" : "") +
      (p.email ? '<div class="em"><span style="word-break:break-all">' + esc(p.email) + "</span>" + tag + v + "</div>" : '<div class="mut sm" style="margin-top:4px">No email found.</div>') +
      (p.why ? '<div class="mut sm" style="margin-top:4px">' + esc(p.why) + "</div>" : "") +
      '<div class="row" style="margin-top:8px">' +
      '<button class="btn sm" data-write="' + i + '">Draft email</button>' +
      (p.email ? '<button class="btn o sm" data-copyem="' + i + '">Copy email</button>' : "") +
      (p.email && S.verify && !p._verify ? '<button class="btn o sm" data-verify="' + i + '">Verify</button>' : "") +
      (safeUrl(p.linkedin) ? '<a class="btn o sm" href="' + esc(safeUrl(p.linkedin)) + '" target="_blank" rel="noopener">LinkedIn ↗</a>' : "") +
      (safeUrl(p.source) ? '<a class="btn x sm" href="' + esc(safeUrl(p.source)) + '" target="_blank" rel="noopener">Where found ↗</a>' : "") + "</div></div>";
  }

  function searchLinks(l) {
    const n = searchName(l.company), e = encodeURIComponent;
    return [["LinkedIn: recruiters", "https://www.linkedin.com/search/results/people/?keywords=" + e(n + " recruiter")],
      ["LinkedIn: HR and talent", "https://www.linkedin.com/search/results/people/?keywords=" + e(n + " talent acquisition human resources")],
      ["Google: HR leaders", "https://www.google.com/search?q=" + e('"' + n + '" ("talent acquisition" OR recruiter OR "HR director" OR "people") site:linkedin.com/in')],
      ["Google: email format", "https://www.google.com/search?q=" + e('"' + n + '" email format')]]
      .map(([t, u]) => '<a class="btn o sm" href="' + esc(u) + '" target="_blank" rel="noopener">' + t + " ↗</a>").join("");
  }

  function drawReach(id) {
    const j = J(id), l = lead(id), el = $("#sec-reach"); if (!el) return;
    const c = comp(id), ct = j.contacts;
    const keepFocus = document.activeElement && document.activeElement.id && el.contains(document.activeElement) ? document.activeElement.id : "";
    let h = '<div class="hd"><h2>Who is hiring</h2>' + (ct ? stamp(ct.generated) + '<button class="btn x sm" id="ctRef">Search again</button>' : "") + "</div>";
    if (j.busy.contacts) h += '<p class="mut sm"><span class="spin"></span> Searching for the recruiter and hiring team. This takes 30–90 seconds.</p><div class="skel" style="width:50%"></div><div class="skel" style="width:70%"></div>';
    else if (j.busy.peek && !ct) h += '<div class="skel" style="width:50%"></div>';
    else if (!ct) {
      h += j.err.contacts ? errHTML(j.err.contacts, "ctGo") : '<p class="mut sm">Not searched yet.</p><div class="row"><button class="btn o sm" id="ctGo">Search now</button></div>';
    } else {
      if (ct.is_agency) h += '<div class="note" style="margin-bottom:8px">Agency post' + (ct.agency ? " (" + esc(ct.agency) + ")" : "") + ": the recruiter can tell you which company it is.</div>";
      h += (ct.people || []).length ? ct.people.map(personHTML).join("") : '<p class="mut">No named people found. Try the searches below, or a general inbox.</p>';
      const extra = [];
      if (ct.email_format && ct.email_format.pattern) extra.push("Email format: <b style=\"font-weight:500\">" + esc(ct.email_format.pattern) + (ct.email_format.domain ? "@" + esc(ct.email_format.domain.replace(/^@/, "")) : "") + "</b> " + ext(ct.email_format.source, "source"));
      if (ct.general_inbox) extra.push("General inbox: " + esc(ct.general_inbox));
      if ((ct.posting_emails || []).length) extra.push("On the posting: " + ct.posting_emails.map(esc).join(", "));
      if (extra.length) h += '<div class="blk"><ul class="clean">' + extra.map((x) => "<li>" + x + "</li>").join("") + "</ul></div>";
      if ((ct.tips || []).filter(Boolean).length) h += '<div class="blk"><h3>Tips</h3><ul class="clean">' + ct.tips.filter(Boolean).map((x) => "<li>" + esc(x) + "</li>").join("") + "</ul></div>";
    }
    if (S.apollo) h += apolloHTML(id);
    h += '<details class="blk"><summary class="mut sm">Search LinkedIn and Google yourself</summary><div class="row" style="margin-top:8px">' + searchLinks(l) + "</div></details>";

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
      '<div class="rtabs seg" role="tablist">' + [["base", "Base resume"], ["tailor", "Tailor for a job"], ["compare", "Base vs tailored"], ["export", "Preview & export"]].map(([k2, t]) =>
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
      '<button class="btn" id="tSave">Save this version</button><button class="btn o" id="tCompare">Compare with base</button><button class="btn o" id="tExport">Preview & export</button></div></div>';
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
    $("#tExport").onclick = () => { S.rmode = "export"; S.exportWhich = id; drawStudio(); };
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

  function drawExport() {
    const el = $("#studio");
    const which = S.exportWhich !== undefined ? S.exportWhich : S.rlead && S.tail[S.rlead] ? S.rlead : "";
    S.exportWhich = which;
    const opts = '<option value="">Base resume</option>' + Object.keys(S.tail).filter((id) => lead(id)).map((id) => '<option value="' + esc(id) + '"' + (id === which ? " selected" : "") + ">Tailored: " + esc(lead(id).role + " · " + lead(id).company) + (S.tail[id].dirty ? " (unsaved)" : "") + "</option>").join("");
    const r = which && S.tail[which] ? S.tail[which].resume : S.baseDraft || S.base;
    el.innerHTML = '<div class="card"><div class="kv"><div><label class="f" for="xWhich">Version</label><select id="xWhich">' + opts + "</select></div>" +
      '<div class="row" style="align-items:flex-end"><button class="btn" id="xPrint">Print / Save as PDF</button><button class="btn o" id="xText">Copy as plain text</button></div></div>' +
      '<p class="mut sm" style="margin-top:10px">In the print window, choose <b style="font-weight:500">Save as PDF</b>, paper size <b style="font-weight:500">Letter</b>, and turn off <b style="font-weight:500">Headers and footers</b>. Keep <b style="font-weight:500">Background graphics</b> on so the colored bands print. On iPhone: Share → Print, then pinch out on the preview to save a PDF.</p></div>' +
      '<div class="paper sec" id="paper"><div id="pv"></div></div>';
    $("#pv").innerHTML = AK.R.printHTML(r);
    fitPaper();
    $("#xWhich").onchange = (e) => { S.exportWhich = e.target.value; drawExport(); };
    $("#xText").onclick = () => copy(AK.R.text(r), "Plain-text resume");
    $("#xPrint").onclick = () => {
      $("#printRoot").innerHTML = AK.R.printHTML(r);
      const old = document.title, l = which && lead(which);
      document.title = ((r.header && r.header.name) || "Resume") + " Resume" + (l ? " - " + searchName(l.company) : "");
      const done = () => { document.title = old; window.removeEventListener("afterprint", done); };
      window.addEventListener("afterprint", done);
      window.print();
      setTimeout(done, 1500);
    };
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
