/* Talks to the portal's Apps Script backend (backend/Code.gs). No personal data lives in this file:
   everything comes from the Sheet at runtime, behind the passcode. */
window.AK = window.AK || {};

AK.config = {
  // The main backend's web app URL, ending in /exec (SETUP.md, step 5).
  api: "https://script.google.com/macros/s/AKfycbxkkbJXsiGrotwZE2hgBGrBxKo4VAdN0lLsqMKTOi6cWO9VtpBLnq7DnktQSsQWqab7ng/exec",
  // Optional: the Gmail drafter's web app URL, ending in /exec (SETUP.md, step 8).
  drafter: ""
};

AK.pass = {
  get: function () { try { return sessionStorage.getItem("ak-pass") || ""; } catch (e) { return ""; } },
  set: function (v) { try { if (v) sessionStorage.setItem("ak-pass", v); else sessionStorage.removeItem("ak-pass"); } catch (e) {} }
};

/* Every call resolves to { ok: true, ... } or { ok: false, error, code? }; it never throws. */
AK.call = async function (action, data) {
  const body = Object.assign({ action: action, pass: AK.pass.get() }, data || {});
  if (AK.mock) {
    try { return await AK.mock(action, JSON.parse(JSON.stringify(body))); }
    catch (e) { return { ok: false, error: "Mock error: " + e.message }; }
  }
  if (!AK.config.api) return { ok: false, error: "The portal is not connected to its Sheet yet. Jordan needs to add the backend URL (see SETUP.md)." };
  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, 330000);
  try {
    // text/plain keeps this a "simple" request, so Apps Script needs no CORS preflight.
    const r = await fetch(AK.config.api, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body), signal: ctrl.signal, redirect: "follow" });
    if (!r.ok) return { ok: false, error: "The server answered " + r.status + ". Try again in a minute." };
    const out = await r.json().catch(function () { return null; });
    return out && typeof out === "object" ? out : { ok: false, error: "The server sent back something unreadable. Try again." };
  } catch (e) {
    return { ok: false, error: e && e.name === "AbortError" ? "That took too long. Try again." : "Could not reach the server. Check your connection and try again." };
  } finally {
    clearTimeout(timer);
  }
};
