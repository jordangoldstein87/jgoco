/* Resume helpers: the editor, diffs, AI suggestions, print layout and plain text.
   A resume is { header:{name,credentials,location,email,phone,linkedin,headline}, summary, skills:[],
   experience:[{title,org,meta,bullets:[{label,text}]}], education:[{item,detail,content}],
   certifications:[...], awards:[...], ...extra fields the backend round-trips }. */
window.AK = window.AK || {};
AK.R = (function () {
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clone = (o) => JSON.parse(JSON.stringify(o || {}));
  const LISTS = ["education", "certifications", "awards"];

  function normalize(r) {
    r = clone(r);
    r.header = r.header || {};
    r.summary = r.summary || "";
    r.skills = Array.isArray(r.skills) ? r.skills : [];
    r.experience = (Array.isArray(r.experience) ? r.experience : []).map((x) => Object.assign({ title: "", org: "", meta: "" }, x, { bullets: (x.bullets || []).map((b) => ({ label: b.label || "", text: b.text || "" })) }));
    LISTS.forEach((k) => { r[k] = Array.isArray(r[k]) ? r[k] : []; });
    return r;
  }

  /* A bullet's label: its own, or a short "Lead-in:" at the start of the text. */
  function split(b) {
    if (b.label) return { label: b.label, text: b.text };
    const m = String(b.text || "").match(/^([^:.]{3,60}):\s+([\s\S]*)$/);
    return m ? { label: m[1], text: m[2] } : { label: "", text: b.text || "" };
  }
  const bulletStr = (b) => (b.label ? b.label + ": " : "") + (b.text || "");

  /* ---------- plain text, for online application forms ---------- */
  function text(r) {
    r = normalize(r);
    const H = r.header, L = [];
    L.push([String(H.name || "").toUpperCase(), H.credentials].filter(Boolean).join(", "));
    const ct = [H.location, H.email, H.phone, H.linkedin].filter(Boolean).join(" | ");
    if (ct) L.push(ct);
    if (H.headline) L.push(H.headline);
    if (r.summary) L.push("", "SUMMARY", r.summary);
    if (r.skills.length) L.push("", "AREAS OF EXPERTISE", r.skills.join(" · "));
    if (r.experience.length) {
      L.push("", "PROFESSIONAL EXPERIENCE");
      r.experience.forEach((x) => {
        L.push("", [x.title, [x.org, x.meta].filter(Boolean).join(" | ")].filter(Boolean).join(", "));
        x.bullets.forEach((b) => L.push("• " + bulletStr(b)));
      });
    }
    [["EDUCATION", "education"], ["CERTIFICATIONS", "certifications"], ["AWARDS", "awards"]].forEach(([t, k]) => {
      if (r[k].length) { L.push("", t); r[k].forEach((o) => L.push([o.item, o.detail, o.content].filter(Boolean).join(", "))); }
    });
    return L.join("\n");
  }

  /* ---------- the printed resume (matches her PDF layout) ---------- */
  function printHTML(r, edit) {
    r = normalize(r);
    const H = r.header;
    // In edit mode each piece of text is its own editable field, tied to its path in the resume (data-p).
    const F = (p, v, ph, tag) => edit
      ? "<" + (tag || "span") + ' class="ce" contenteditable="true" spellcheck="true" data-p="' + p + '" data-ph="' + esc(ph || "") + '">' + esc(v) + "</" + (tag || "span") + ">"
      : esc(v);
    const X = (list, i, what) => edit ? '<button type="button" class="pe-x" contenteditable="false" data-x="' + list + '" data-i="' + i + '" title="Remove this ' + what + '" aria-label="Remove this ' + what + '">✕</button>' : "";
    const ADD = (list, what) => edit ? '<button type="button" class="pe-add" contenteditable="false" data-add="' + list + '">+ ' + what + "</button>" : "";
    const name = edit ? '<span class="ce" contenteditable="true" data-p="header.name" data-ph="Your name" style="text-transform:uppercase">' + esc(H.name || "") + "</span>" +
        ", " + F("header.credentials", H.credentials || "", "Credentials")
      : esc(String(H.name || "Your name").toUpperCase()) + (H.credentials ? ", " + esc(H.credentials) : "");
    const cts = [["location", "City"], ["email", "Email"], ["phone", "Phone"], ["linkedin", "LinkedIn"]].filter(([k]) => edit || H[k]);
    const contact = cts.map(([k, ph]) => "<span>" + F("header." + k, H[k] || "", ph) + "</span>").join("");
    const head = '<div class="band"><div class="nm">' + name + '</div><div class="ct">' + contact + "</div></div>" +
      (H.headline || edit ? '<div class="tag2">' + F("header.headline", H.headline || "", "Banner line, e.g. PEOPLE OPERATIONS | TRAINING") + "</div>" : '<div style="height:8pt"></div>');
    const secs = [];
    if (r.summary || edit) secs.push('<div class="hs">Summary statement</div>' + (edit ? F("summary", r.summary, "A few sentences about you", "p") : r.summary.split("\n").filter(Boolean).map((p) => "<p>" + esc(p) + "</p>").join("")));
    if (r.skills.length || edit) secs.push('<div class="hs">Areas of expertise</div><div class="sk">' + r.skills.map((s, i) => '<div class="pe-it">' + F("skills." + i, s, "Skill") + X("skills", i, "skill") + "</div>").join("") + "</div>" + ADD("skills", "Add a skill"));
    if (r.experience.length || edit) secs.push('<div class="hs">Professional experience</div>' + r.experience.map((x, i) => {
      const P = "experience." + i;
      const meta = edit ? F(P + ".org", x.org, "Employer") + " &nbsp;|&nbsp; " + F(P + ".meta", x.meta, "Location | Dates")
        : [x.org, x.meta].filter(Boolean).map(esc).join(" &nbsp;|&nbsp; ");
      return '<div class="rl pe-it"><b>' + F(P + ".title", x.title, "Title") + "</b>" + (meta ? ", " + meta : "") + X("experience", i, "role") + "</div>" +
        (x.bullets.length ? "<ul>" + x.bullets.map((b, j) => {
          const s = split(b), Q = P + ".bullets." + j;
          if (!edit) return "<li>" + (s.label ? "<b>" + esc(s.label) + ":</b> " : "") + esc(s.text) + "</li>";
          // A lead-in kept inside the text ("Onboarding: Built…") is edited as one line, so saving keeps its shape.
          return '<li class="pe-it">' + (b.label ? "<b>" + F(Q + ".label", b.label, "Lead-in") + ":</b> " : "") + F(Q + ".text", b.text, "What you did and what changed") + X(P + ".bullets", j, "bullet") + "</li>";
        }).join("") + "</ul>" : "") + ADD(P + ".bullets", "Add a bullet");
    }).join(""));
    [["Education", "education"], ["Certifications", "certifications"], ["Awards", "awards"]].forEach(([t, k]) => {
      if (r[k].length || edit) secs.push('<div class="hs">' + t + "</div>" + r[k].map((o, i) => '<div class="ent pe-it">' + (edit
        ? "<b>" + F(k + "." + i + ".item", o.item, "Name") + "</b>, <i>" + F(k + "." + i + ".detail", o.detail, "Where / who") + "</i>, " + F(k + "." + i + ".content", o.content, "When") + X(k, i, "line")
        : [o.item && "<b>" + esc(o.item) + "</b>", o.detail && "<i>" + esc(o.detail) + "</i>", o.content && esc(o.content)].filter(Boolean).join(", ")) + "</div>").join("") + ADD(k, "Add"));
    });
    const body = secs.map((s, i) => '<div class="' + (i < secs.length - 1 ? "rule" : "") + '">' + s + "</div>").join("");
    // A table header repeats on every printed page, like the band on page 2 of her PDF.
    return '<div class="rz' + (edit ? " pe" : "") + '"><table class="pg"><thead><tr><td>' + head + "</td></tr></thead><tbody><tr><td>" + body + "</td></tr></tbody></table></div>";
  }

  /* ---------- edit right on the page ----------
     Mounts the printed layout on el with every line editable. Enter in a bullet or skill starts a new one;
     Backspace in an empty one removes it. onChange(newR) after every edit; onDraw() after each redraw. */
  function pageEditor(el, r, onChange, onDraw) {
    let cur = normalize(r);
    const draw = (focusP, atEnd) => {
      el.innerHTML = printHTML(cur, true);
      if (onDraw) onDraw();
      if (focusP) { const f = el.querySelector('[data-p="' + focusP + '"]'); if (f) { f.focus(); caret(f, atEnd); } }
    };
    const caret = (f, atEnd) => { const s = window.getSelection(), g = document.createRange(); g.selectNodeContents(f); g.collapse(!atEnd); s.removeAllRanges(); s.addRange(g); };
    const val = (f) => { const t = f.innerText.replace(/\u00a0/g, " "); return f.dataset.p === "summary" ? t.replace(/\n+$/, "") : t.replace(/\n/g, " ").trim(); };
    const changed = () => onChange(clone(cur));
    const listOf = (p) => { const m = p.match(/^(skills|education|certifications|awards|experience\.\d+\.bullets)\.(\d+)/); return m ? { list: m[1], i: +m[2] } : null; };
    const blank = (list) => list === "skills" ? "" : /bullets$/.test(list) ? { label: "", text: "" } : { item: "", detail: "", content: "" };
    const firstField = (list, i) => list === "skills" ? "skills." + i : /bullets$/.test(list) ? list + "." + i + ".text" : list + "." + i + ".item";
    draw();
    el.oninput = (e) => { const f = e.target.closest("[data-p]"); if (!f) return; set(cur, f.dataset.p, val(f)); changed(); };
    el.onkeydown = (e) => {
      const f = e.target.closest("[data-p]"); if (!f) return;
      const p = f.dataset.p, at = listOf(p);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") { e.preventDefault(); const sel = window.getSelection(), g = document.createRange(); g.selectNodeContents(f); sel.removeAllRanges(); sel.addRange(g); return; }
      if (e.key === "Enter" && !e.shiftKey) {
        if (p === "summary") return; // new paragraph
        e.preventDefault();
        if (at && /\.text$|^skills\.\d+$|\.item$/.test(p)) {
          get(cur, at.list).splice(at.i + 1, 0, blank(at.list)); changed(); draw(firstField(at.list, at.i + 1));
        } else f.blur();
      } else if (e.key === "Backspace" && at && !f.innerText.trim()) {
        const item = get(cur, at.list)[at.i];
        const empty = typeof item === "string" ? !item.trim() : !Object.values(item).some((v) => String(v || "").trim());
        if (!empty) return;
        e.preventDefault();
        get(cur, at.list).splice(at.i, 1); changed();
        draw(at.i > 0 ? firstField(at.list, at.i - 1) : "", true);
      }
    };
    // Pasted text comes in plain, so the page keeps its own fonts.
    el.onpaste = (e) => {
      if (!e.target.closest("[data-p]")) return;
      e.preventDefault();
      const t = (e.clipboardData || window.clipboardData).getData("text/plain");
      document.execCommand("insertText", false, t);
    };
    el.onclick = (e) => {
      const x = e.target.closest("[data-x]"), a = e.target.closest("[data-add]");
      if (x) {
        const list = get(cur, x.dataset.x), i = +x.dataset.i, it = list[i];
        const what = typeof it === "string" ? it : (it.title || it.item || it.label || it.text || "");
        if (String(what).trim() && !confirm("Remove \"" + String(what).slice(0, 60) + "\"?")) return;
        list.splice(i, 1); changed(); draw();
      } else if (a) {
        const list = get(cur, a.dataset.add); list.push(blank(a.dataset.add)); changed(); draw(firstField(a.dataset.add, list.length - 1));
      }
    };
    return { get: () => clone(cur) };
  }

  /* ---------- word diff ---------- */
  function diff(a, b) {
    const A = String(a || "").split(/(\s+)/), B = String(b || "").split(/(\s+)/);
    const n = A.length, m = B.length;
    if (n * m > 400000) return "<del>" + esc(a) + "</del> <ins>" + esc(b) + "</ins>";
    const T = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) T[i][j] = A[i] === B[j] ? T[i + 1][j + 1] + 1 : Math.max(T[i + 1][j], T[i][j + 1]);
    let i = 0, j = 0, out = "";
    const put = (tag, s) => { out += tag ? "<" + tag + ">" + esc(s) + "</" + tag + ">" : esc(s); };
    while (i < n && j < m) {
      if (A[i] === B[j]) { put("", A[i]); i++; j++; }
      else if (T[i + 1][j] >= T[i][j + 1]) { put("del", A[i]); i++; }
      else { put("ins", B[j]); j++; }
    }
    while (i < n) put("del", A[i++]);
    while (j < m) put("ins", B[j++]);
    return out.replace(/<\/del>(\s*)<del>/g, "$1").replace(/<\/ins>(\s*)<ins>/g, "$1");
  }

  /* Numbers in an AI rewrite that do not appear anywhere in her base resume. */
  const nums = (s) => (String(s || "").match(/\d[\d,.]*/g) || []).map((x) => x.replace(/,/g, "").replace(/\.+$/, ""));
  function newNumbers(base, after) {
    const have = new Set(nums(text(base)));
    return Array.from(new Set(nums(after))).filter((x) => !have.has(x));
  }

  /* Applies one AI suggestion to a tailored copy. Returns { r } or { error }. */
  function apply(r, s) {
    r = normalize(r);
    const t = String(s.target || s.section || "");
    if (s.section === "summary" || t === "summary") { r.summary = s.after; return { r }; }
    if (s.section === "headline" || t === "headline") { r.header.headline = s.after; return { r }; }
    if (s.section === "skills" || t === "skills") {
      const list = String(s.after).split(/\s*·\s*|\n/).map((x) => x.trim()).filter(Boolean);
      if (!list.length) return { error: "That skills suggestion was empty." };
      r.skills = list; return { r };
    }
    const m = t.match(/^b:(\d+):(\d+)$/);
    if (!m) return { error: "This suggestion does not point at a line in the resume." };
    const role = r.experience[+m[1]], b = role && role.bullets[+m[2]];
    if (!b) return { error: "That bullet is no longer in this copy (it may have moved). Get fresh suggestions." };
    const lm = String(s.after).match(/^([^:.]{3,60}):\s+([\s\S]*)$/);
    if (b.label && lm) { b.label = lm[1]; b.text = lm[2]; }
    else if (b.label) { b.label = ""; b.text = s.after; }
    else b.text = s.after;
    return { r };
  }

  function currentOf(r, s) {
    r = normalize(r);
    const t = String(s.target || s.section || "");
    if (t === "summary" || s.section === "summary") return r.summary;
    if (t === "headline" || s.section === "headline") return r.header.headline || "";
    if (t === "skills" || s.section === "skills") return r.skills.join(" · ");
    const m = t.match(/^b:(\d+):(\d+)$/);
    const b = m && r.experience[+m[1]] && r.experience[+m[1]].bullets[+m[2]];
    return b ? bulletStr(b) : null;
  }

  /* ---------- the editor ---------- */
  const get = (o, p) => p.split(".").reduce((a, k) => (a == null ? a : a[k]), o);
  function set(o, p, v) { const ks = p.split("."); const last = ks.pop(); const t = ks.reduce((a, k) => a[k], o); t[last] = v; }

  function ctl(list, i) {
    return '<div class="ctl"><button type="button" data-act="up" data-list="' + list + '" data-i="' + i + '" aria-label="Move up">↑</button>' +
      '<button type="button" data-act="down" data-list="' + list + '" data-i="' + i + '" aria-label="Move down">↓</button>' +
      '<button type="button" data-act="del" data-list="' + list + '" data-i="' + i + '" aria-label="Remove">✕</button></div>';
  }
  const inp = (p, v, ph) => '<input type="text" data-p="' + p + '" value="' + esc(v) + '" placeholder="' + esc(ph || "") + '">';
  const area = (p, v, ph, rows) => '<textarea data-p="' + p + '" rows="' + (rows || 3) + '" placeholder="' + esc(ph || "") + '">' + esc(v) + "</textarea>";

  function editorHTML(r) {
    const H = r.header;
    let h = '<div class="grp"><h3>Header</h3><div class="kv">' +
      [["name", "Name"], ["credentials", "Credentials (e.g. aPHR)"], ["location", "City"], ["email", "Email"], ["phone", "Phone"], ["linkedin", "LinkedIn"]]
        .map(([k, l]) => '<div><label class="f">' + l + "</label>" + inp("header." + k, H[k] || "") + "</div>").join("") +
      '</div><div style="margin-top:10px"><label class="f">Banner line under your name</label>' + inp("header.headline", H.headline || "", "e.g. PEOPLE OPERATIONS | TRAINING") + "</div></div>";
    h += '<div class="grp"><h3>Summary</h3>' + area("summary", r.summary, "A few sentences about you", 6) + "</div>";
    h += '<div class="grp"><h3>Areas of expertise</h3>' + r.skills.map((s, i) => '<div class="item"><div>' + inp("skills." + i, s) + "</div>" + ctl("skills", i) + "</div>").join("") +
      '<button type="button" class="btn o sm" data-act="add" data-list="skills">+ Add a skill</button></div>';
    h += '<div class="grp"><h3>Experience</h3>' + r.experience.map((x, i) =>
      '<div class="role"><div class="item"><div>' + inp("experience." + i + ".title", x.title, "Title") + inp("experience." + i + ".org", x.org, "Employer") +
      inp("experience." + i + ".meta", x.meta, "Location | Dates") + "</div>" + ctl("experience", i) + "</div>" +
      x.bullets.map((b, j) => '<div class="item bul"><div>' + inp("experience." + i + ".bullets." + j + ".label", b.label, "Lead-in (optional), e.g. Onboarding") +
        area("experience." + i + ".bullets." + j + ".text", b.text, "What you did and what changed", 3) + "</div>" + ctl("experience." + i + ".bullets", j) + "</div>").join("") +
      '<button type="button" class="btn o sm" data-act="add" data-list="experience.' + i + '.bullets">+ Add a bullet</button></div>').join("") +
      '<button type="button" class="btn o sm" data-act="add" data-list="experience">+ Add a role</button></div>';
    [["Education", "education"], ["Certifications", "certifications"], ["Awards", "awards"]].forEach(([t, k]) => {
      h += '<div class="grp"><h3>' + t + "</h3>" + r[k].map((o, i) => '<div class="item"><div>' + inp(k + "." + i + ".item", o.item, "Name") +
        '<div class="kv">' + inp(k + "." + i + ".detail", o.detail, "Where / who") + inp(k + "." + i + ".content", o.content, "When") + "</div></div>" + ctl(k, i) + "</div>").join("") +
        '<button type="button" class="btn o sm" data-act="add" data-list="' + k + '">+ Add</button></div>';
    });
    return h;
  }

  /* Mounts an editor on el, editing a copy of r; onChange(newR) after every edit. */
  function editor(el, r, onChange) {
    let cur = normalize(r);
    const draw = () => { el.innerHTML = '<div class="ed">' + editorHTML(cur) + "</div>"; };
    draw();
    el.oninput = (e) => { const p = e.target.dataset && e.target.dataset.p; if (!p) return; set(cur, p, e.target.value); onChange(clone(cur)); };
    el.onclick = (e) => {
      const b = e.target.closest("button[data-act]"); if (!b) return;
      const list = get(cur, b.dataset.list), i = +b.dataset.i, act = b.dataset.act;
      if (act === "add") {
        const k = b.dataset.list;
        list.push(k === "skills" ? "" : k === "experience" ? { title: "", org: "", meta: "", bullets: [] } : /bullets$/.test(k) ? { label: "", text: "" } : { item: "", detail: "", content: "" });
      } else if (act === "del") {
        const what = typeof list[i] === "string" ? list[i] : (list[i].title || list[i].item || list[i].label || list[i].text || "");
        if (String(what).trim() && !confirm("Remove \"" + String(what).slice(0, 60) + "\"?")) return;
        list.splice(i, 1);
      } else if (act === "up" && i > 0) list.splice(i - 1, 0, list.splice(i, 1)[0]);
      else if (act === "down" && i < list.length - 1) list.splice(i + 1, 0, list.splice(i, 1)[0]);
      else return;
      draw(); onChange(clone(cur));
      if (act === "add") { const ins = el.querySelectorAll('[data-p^="' + b.dataset.list + '."]'); const last = ins[ins.length - 1]; if (last) last.focus(); }
    };
    return { get: () => clone(cur) };
  }

  /* ---------- side by side ---------- */
  function compareHTML(base, tail) {
    base = normalize(base); tail = normalize(tail);
    const col = (r, other, isTail) => {
      let h = "<h3>Banner</h3><div>" + esc(r.header.headline || "—") + "</div><h3>Summary</h3>";
      h += isTail && r.summary !== other.summary ? '<div class="diff chg">' + diff(other.summary, r.summary) + "</div>" : "<div>" + esc(r.summary) + "</div>";
      h += "<h3>Areas of expertise</h3>";
      h += isTail && r.skills.join("|") !== other.skills.join("|") ? '<div class="chg">' + r.skills.map(esc).join(" · ") + "</div>" : "<div>" + r.skills.map(esc).join(" · ") + "</div>";
      h += "<h3>Experience</h3>" + r.experience.map((x, i) => {
        const o = other.experience[i];
        return "<p><b>" + esc(x.title) + "</b>" + (x.org ? ", " + esc(x.org) : "") + "</p><ul class=\"clean\">" + x.bullets.map((b, j) => {
          const ob = o && o.bullets[j];
          const same = ob && bulletStr(ob) === bulletStr(b);
          return isTail && !same ? '<li class="diff chg">' + diff(ob ? bulletStr(ob) : "", bulletStr(b)) + "</li>" : "<li>" + esc(bulletStr(b)) + "</li>";
        }).join("") + "</ul>";
      }).join("");
      return h;
    };
    return '<div class="cmp"><div class="card col"><div class="kick">Base</div>' + col(base, tail, false) + '</div><div class="card col"><div class="kick">Tailored (changes highlighted)</div>' + col(tail, base, true) + "</div></div>";
  }

  return { esc, clone, normalize, text, printHTML, pageEditor, diff, apply, currentOf, newNumbers, editor, compareHTML, bulletStr };
})();
