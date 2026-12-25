/* BBQ — app logic. Data lives in data.json in the GitHub repo; edits are kept as a local
   draft until you press "Save to GitHub", which commits data.json through the GitHub API.
   Views are hash routes: #/ (up next), #/journal[?by=dish|day=], #/dish/<base>[?angle=], #/angle/<angle>[?base=],
   #/settings. Old #/dishes, #/log and #/catalog links redirect. */
(() => {
  const S = window.BBQScore;
  const $ = (sel, el = document) => el.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const enc = encodeURIComponent;
  const todayISO = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  const slug = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const ls = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
    del(k) { try { localStorage.removeItem(k); } catch {} },
  };
  const TYPES = ["Meat", "Side", "Dessert", "Leftovers"];
  const TYPE_PLURAL = { Meat: "Meat", Side: "Sides", Sauce: "Sauces", Dessert: "Desserts", Leftovers: "Leftovers" };
  const PICK_TYPES = TYPES.filter((t) => t !== "Sauce");   // side sauces count for recency but aren't picks
  const GRADES = ["A+", "A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D", "F", "N/A"];
  const GP = { "A+": 4.3, A: 4, "A-": 3.7, "B+": 3.3, B: 3, "B-": 2.7, "C+": 2.3, C: 2, "C-": 1.7, D: 1, F: 0 };
  const gradeClass = (g) => (g && /^[A-F]/.test(g) ? "g-" + g[0] : "");
  const DIM_HELP = {
    dish: "You cooked this exact dish.",
    base: "Same main thing with a different angle (pork ribs Memphis vs. pork ribs Szechuan).",
    angle: "Same angle on something else (Memphis ribs vs. Memphis chicken).",
    protein: "Same animal (any pork vs. any pork).",
  };
  const fmt = (iso, o = { weekday: "short", month: "short", day: "numeric", year: "numeric" }) =>
    iso ? new Date(iso + "T12:00:00Z").toLocaleDateString(undefined, { ...o, timeZone: "UTC" }) : "";
  const plural = (n, w, p = w + "s") => `${n} ${n === 1 ? w : p}`;
  const ago = (n) => n < 14 ? `${n}d ago` : n < 60 ? `${Math.round(n / 7)}w ago` : n < 548 ? `${Math.round(n / 30.4)}mo ago` : `${(n / 365).toFixed(1)}y ago`;
  const href = {
    dish: (b, a) => `#/dish/${enc(b)}${a ? "?angle=" + enc(a) : ""}`,
    angle: (a, b) => `#/angle/${enc(a)}${b ? "?base=" + enc(b) : ""}`,
    day: (d) => `#/journal?day=${d}`,
  };

  // ---------- state ----------
  const st = {
    data: null, idx: null, cooks: null, dirty: false, sha: null, selected: new Set(), reheating: new Set(),   // reheating: selected dishes to log as reheated
   
    route: { view: "pick", id: "", q: {} },
    f: { asOf: todayISO(), type: "All", maxHours: "", maxWork: "", going: false, hideOvernight: false, q: "" },
    logDate: todayISO(),
    j: { q: "", type: "All" },
    fz: { open: false, editing: null },   // Freezer list on Up next
    editing: null,   // id of the cook day open for editing in the Journal
  };
  const cfg = () => {
    const c = ls.get("sq.cfg") || {};
    if (!c.owner && location.hostname.endsWith(".github.io")) {
      c.owner = location.hostname.split(".")[0];
      c.repo = location.pathname.split("/").filter(Boolean)[0] || `${c.owner}.github.io`;
    }
    return { branch: "main", ...c };
  };
  const reindex = () => { st.idx = S.index(st.data); st.cooks = buildCooks(); };
  // Every cooked dish as {s: cook day, d: dish, it: {grade, notes}}, newest first, keyed three ways.
  function buildCooks() {
    const base = {}, angle = {}, dish = {};
    for (const s of [...st.data.log].sort((a, b) => b.date.localeCompare(a.date)))
      for (const id of s.dishes) {
        const d = st.idx.dishes[id]; if (!d) continue;
        const e = { s, d, it: (s.items || {})[id] || {} };
        (base[d.base] ||= []).push(e); (dish[d.id] ||= []).push(e);
        if (d.angle) (angle[d.angle] ||= []).push(e);
      }
    return { base, angle, dish };
  }
  function summarize(es = []) {
    const days = [...new Set(es.map((e) => e.s.date))];
    const gs = es.map((e) => e.it.grade).filter((g) => g in GP);
    const mean = gs.length ? gs.reduce((t, g) => t + GP[g], 0) / gs.length : null;
    const avg = mean == null ? null : Object.keys(GP).reduce((b, g) => (Math.abs(GP[g] - mean) < Math.abs(GP[b] - mean) ? g : b));
    const best = gs.length ? gs.reduce((b, g) => (GP[g] > GP[b] ? g : b)) : null;
    // Cover: a photo from the best-graded cook (ungraded cooks last); among those, the one that shows this
    // dish alone (or with the fewest other dishes), then the most recent.
    let cover = null, coverRank = null;
    for (const e of es) for (const p of photosFor(e.s, [e.d.id])) {
      const r = [-(GP[e.it.grade] ?? -1), (e.s.photoTags || {})[p]?.length ?? e.s.dishes.length];
      if (!coverRank || r[0] < coverRank[0] || (r[0] === coverRank[0] && r[1] < coverRank[1])) { cover = p; coverRank = r; }
    }
    return { n: days.length, last: days[0], first: days[days.length - 1], avg, best, graded: gs.length, cover };
  }
  const baseName = (id) => st.idx.bases[id]?.name ?? id;
  const angleName = (id) => st.idx.angles[id]?.name ?? id;
  const dishName = (d) => baseName(d.base) + (d.angle ? " · " + angleName(d.angle) : "");
  const dishHTML = (d, link = true) => {
    const a = d.angle && st.idx.angles[d.angle];
    if (!link) return `<span class="name">${esc(baseName(d.base))}</span>${a ? `<span class="angle">${esc(a.name)}</span>` : ""}`;
    return `<a class="name" href="${href.dish(d.base)}">${esc(baseName(d.base))}</a>${a ? `<a class="angle" href="${href.dish(d.base, d.angle)}">${esc(a.name)}</a>` : ""}`;
  };
  const withHTML = (it) => (it.reheated ? `<span class="with">reheated</span>` : "") + ((it.with || []).length ? `<span class="with">with ${esc(it.with.join(" & "))}</span>` : "");
  const nextOf = (d) => [st.idx.bases[d.base]?.next, d.next].filter(Boolean).join(" · ");
  // Side-sauce suggestions: every "with" so far, sauces named in Next time ("with A / B") and Other ideas, and the angles.
  const sauceNames = () => {
    const fromText = [st.data.ideas, ...st.data.dishes.map((d) => d.next), ...st.data.bases.map((b) => b.next)].filter(Boolean)
      .flatMap((t) => [...t.matchAll(/(?:\bwith|sauces to make:)\s+([^·]+)/gi)].flatMap((m) => m[1].split(/\s*[\/,]\s*/)))
      .map((x) => x.trim()).filter(Boolean);
    return [...new Set([...st.data.log.flatMap((s) => Object.values(s.items || {}).flatMap((it) => it.with || [])), ...fromText, ...st.data.angles.map((a) => a.name)])].sort((a, b) => a.localeCompare(b));
  };
  const gradeHTML = (g) => g ? `<span class="grade ${gradeClass(g)}" title="Grade">${esc(g)}</span>` : `<span class="grade none" title="Not graded">–</span>`;
  // Photos belong to a cook day; s.photoTags = {photo: [dish ids it shows]}. Untagged photos count for every dish that day.
  const photosFor = (s, ids) => { const t = s.photoTags || {}; return (s.photos || []).filter((p) => !t[p] || t[p].some((x) => ids.includes(x))); };
  const dayCap = (s, p) => `${fmt(s.date)} · ${((s.photoTags || {})[p] || s.dishes).map((id) => st.idx.dishes[id]).filter(Boolean).map(dishName).join(", ")}`;
  const photoHTML = (p, s) => `<img loading="lazy" src="photos/thumb/${enc(p)}" data-full="photos/${enc(p)}" data-cap="${esc(dayCap(s, p))}" alt="">`;
  const stripHTML = (s, list = s.photos || []) => list.length ? `<div class="strip" data-gallery>${list.map((p) => photoHTML(p, s)).join("")}</div>` : "";
  const coverHTML = (sm, name) => sm.cover ? `<img loading="lazy" src="photos/thumb/${enc(sm.cover)}" alt="">` : `<span class="ph">${esc((name || "?")[0])}</span>`;

  function toast(msg) {
    const t = $("#toast"); t.textContent = msg; t.classList.add("show");
    clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), 2200);
  }
  // A draft remembers which copy of data.json it was made from, so a draft made on an older copy
  // can never hide days added to the repo since.
  const fingerprint = (d) => { const x = JSON.stringify(d); let h = 5381; for (let i = 0; i < x.length; i++) h = (h * 33 + x.charCodeAt(i)) | 0; return x.length + ":" + h; };
  // It also keeps that copy (orig), so if data.json changes on GitHub meanwhile, the edits can be carried over.
  const keepDraft = () => ls.set("sq.draft", { base: st.base, orig: st.remote, data: st.data });
  function markDirty() { st.dirty = true; reindex(); keepDraft(); autoSave(); renderStatus(); }
  // Edits save to GitHub on their own a moment after you make them (on a device with a token), so a
  // change made on the phone is on the laptop the next time it looks. Until then they're kept here.
  function autoSave(ms = 2000) { if (!cfg().token) return; clearTimeout(autoSave.h); autoSave.h = setTimeout(saveRemote, ms); }
  // A draft set aside (or merged) is kept as a backup; earlier backups are kept too, the last few of them.
  function stash(draft) {
    const prev = ls.get("sq.draft.stale"); if (prev) ls.set("sq.draft.stale." + Date.now(), prev);
    const old = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith("sq.draft.stale.")) old.push(k); }
    old.sort().slice(0, -4).forEach((k) => ls.del(k));
    ls.set("sq.draft.stale", draft);
  }
  const clone = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
  // Three-way merge: what `mine` changed since `orig`, carried onto `theirs` (a newer copy of data.json).
  // Dishes, bases and angles merge field by field, cook days whole. Where both changed the same thing,
  // or the edit was to something since removed, the newer copy wins and it counts as a clash.
  function rebase(orig, mine, theirs) {
    const out = clone(theirs), js = JSON.stringify, n = { moved: 0, clash: 0 }, LISTS = ["bases", "dishes", "angles", "log", "freezer"];
    const take = (o, m, t, set) => {
      if (js(m) === js(o) || js(t) === js(m)) return;
      if (js(t) === js(o)) { set(clone(m)); n.moved++; } else n.clash++;
    };
    for (const kind of LISTS) {
      const byId = (a) => new Map((a || []).map((x) => [x.id, x]));
      const O = byId(orig[kind]), M = byId(mine[kind]), T = byId(out[kind]);
      for (const [id, m] of M) {
        const o = O.get(id), t = T.get(id);
        if (!o) { if (!t) { (out[kind] ||= []).push(clone(m)); n.moved++; } else if (js(t) !== js(m)) n.clash++; continue; }
        if (js(m) === js(o)) continue;
        if (!t) { n.clash++; continue; }
        if (kind === "log") take(o, m, t, (v) => { out.log[out.log.indexOf(t)] = v; });
        else for (const f of new Set([...Object.keys(o), ...Object.keys(m)])) take(o[f], m[f], t[f], (v) => { if (v === undefined) delete t[f]; else t[f] = v; });
      }
      for (const [id, o] of O) if (!M.has(id) && T.has(id)) {   // deleted here
        const t = T.get(id);
        if (js(t) === js(o)) { out[kind] = out[kind].filter((x) => x !== t); n.moved++; } else n.clash++;
      }
    }
    for (const k of new Set([...Object.keys(orig), ...Object.keys(mine)])) if (!LISTS.includes(k))
      take(orig[k], mine[k], out[k], (v) => { if (v === undefined) delete out[k]; else out[k] = v; });
    out.log.sort((a, b) => a.date.localeCompare(b.date));
    return { data: out, ...n };
  }
  const carriedMsg = (r) => `Carried ${plural(r.moved, "unsaved edit")} over to the newer copy of the log` + (r.clash ? `; ${r.clash} clashed and kept the newer value` : "");

  // ---------- GitHub I/O ----------
  const b64enc = (str) => { const bytes = new TextEncoder().encode(str); let bin = ""; bytes.forEach((b) => (bin += String.fromCharCode(b))); return btoa(bin); };
  const b64dec = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\n/g, "")), (c) => c.charCodeAt(0)));
  async function gh(method, body) {
    const c = cfg();
    const url = `https://api.github.com/repos/${c.owner}/${c.repo}/contents/data.json` + (method === "GET" ? `?ref=${encodeURIComponent(c.branch)}` : "");
    const r = await fetch(url, {
      method, cache: "no-store",
      headers: { Authorization: `Bearer ${c.token}`, Accept: "application/vnd.github+json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) throw new Error(`GitHub ${r.status}: ${(await r.json().catch(() => ({}))).message || r.statusText}`);
    return r.json();
  }
  async function loadRemote() {
    const c = cfg();
    if (c.token && c.owner && c.repo) {
      try {
        const j = await gh("GET");
        st.sha = j.sha; if (badToken()) st.failed = false;
        return JSON.parse(b64dec(j.content));
      } catch (e) { if (!/GitHub 40[134]/.test(e.message)) throw e; st.failed = e.message; }   // e.g. an expired token: read the public copy
    }
    const r = await fetch("data.json?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) throw new Error("Couldn't load data.json");
    return r.json();
  }
  async function saveRemote() {
    const c = cfg();
    if (!c.token) { location.hash = "#/settings"; toast("Add your GitHub token first"); return; }
    clearTimeout(autoSave.h);
    if (st.saving) { st.again = true; return; }
    if (!st.dirty) return;
    st.saving = true; st.failed = false; renderStatus();
    try {
      for (let tries = 0; ; tries++) {
        const cur = await gh("GET");               // always use the latest sha
        const now = JSON.parse(b64dec(cur.content));
        if (st.remote && fingerprint(now) !== fingerprint(st.remote)) {   // saved from another device since this copy loaded
          const r = rebase(st.remote, st.data, now);
          st.data = r.data; st.remote = clone(now); st.base = fingerprint(now); reindex(); keepDraft();
          if (!document.activeElement?.matches("input, textarea, select")) render();   // don't wipe what's being typed
          if (r.clash) toast(carriedMsg(r));
        }
        const sent = JSON.stringify(st.data, null, 1) + "\n";
        if (sent !== b64dec(cur.content)) try {
          const j = await gh("PUT", { message: `Update data (${todayISO()})`, branch: c.branch, sha: cur.sha, content: b64enc(sent) });
          st.sha = j.content.sha;
        } catch (e) { if (/GitHub (409|422)/.test(e.message) && tries < 3) continue; throw e; }   // saved elsewhere in between
        st.remote = JSON.parse(sent); st.base = fingerprint(st.remote);
        if (JSON.stringify(st.data, null, 1) + "\n" === sent) { st.dirty = false; ls.del("sq.draft"); }
        else { keepDraft(); st.again = true; }    // edited while this was saving
        break;
      }
    } catch (e) { st.failed = e.message; toast("Couldn't save: " + e.message); }
    st.saving = false; renderStatus();
    if (st.again) { st.again = false; if (st.dirty) autoSave(500); }
  }
  // Pick up what other devices saved: when this tab comes back into view, and every minute while it's open.
  async function refresh(quiet) {
    if (!st.data || st.saving || st.refreshing) return;
    if (st.dirty) { if (!(quiet && st.failed)) autoSave(0); return; }   // the timer doesn't keep retrying a failed save
    const at = st.base; st.refreshing = true;
    let remote; try { remote = await loadRemote(); } catch { remote = null; }
    st.refreshing = false;
    if (!remote || st.dirty || st.saving || st.base !== at || fingerprint(remote) === st.base) return;
    st.data = remote; st.base = fingerprint(remote); st.remote = clone(remote); reindex();
    if (!document.activeElement?.matches("input, textarea, select")) render();
  }
  const visible = () => document.visibilityState === "visible";
  const badToken = () => /GitHub 40[134]/.test(st.failed || "");
  document.addEventListener("visibilitychange", () => {
    if (visible()) refresh();
    else if (st.dirty && cfg().token && !st.saving) saveRemote();   // leaving the page: save now, not in 2s
  });
  window.addEventListener("focus", () => refresh());
  window.addEventListener("online", () => { st.failed = false; refresh(); });
  setInterval(() => { if (visible()) refresh(true); }, 60000);

  // ---------- data mutations ----------
  function ensureAngle(name) {
    const hit = st.data.angles.find((a) => slug(a.name) === slug(name));
    if (hit) return hit.id;
    const id = slug(name); st.data.angles.push({ id, name }); return id;
  }
  function ensureDish(baseId, angleId) {
    const id = angleId ? `${baseId}--${angleId}` : baseId;
    if (!st.data.dishes.find((d) => d.id === id))
      st.data.dishes.push({ id, base: baseId, angle: angleId || null, interest: null, notes: "" });
    return id;
  }
  // Add dishes to the session on `date` (creating it). If a plain "base only" placeholder from the
  // seed is already there for the same base, the more specific angled dish replaces it.
  function logDishes(date, ids) {
    let s = st.data.log.find((x) => x.date === date);
    if (!s) { s = { id: "s-" + date + "-" + Math.random().toString(36).slice(2, 6), date, dishes: [], note: "", items: {}, photos: [] }; st.data.log.push(s); }
    s.items ||= {}; s.photos ||= [];
    for (const id of ids) {
      const d = st.data.dishes.find((x) => x.id === id);
      if (d && d.angle && s.dishes.includes(d.base)) {
        s.dishes = s.dishes.filter((o) => o !== d.base);
        if (s.items[d.base] && !s.items[id]) s.items[id] = s.items[d.base];
        delete s.items[d.base];
        for (const t of Object.values(s.photoTags || {})) { const i = t.indexOf(d.base); if (i >= 0) t[i] = id; }
      }
      if (!s.dishes.includes(id)) s.dishes.push(id);
    }
    st.data.log.sort((a, b) => a.date.localeCompare(b.date));
  }
  function addBase(name, type = "Meat") {
    const id = slug(name);
    if (!st.data.bases.some((b) => b.id === id))
      st.data.bases.push({ id, name, type, proteins: [], interest: 4, smokeHrs: null, hours: null, overnight: false, prepDays: null, smoker: true, leftoversOf: "", notes: "" });
    return id;
  }
  // "Pork ribs · Memphis", "Pork ribs Memphis" or "Pork ribs" → a dish id, creating the angle (and base) if new.
  function dishFromName(raw) {
    const name = raw.replace(/\s+/g, " ").trim(); if (!name) return null;
    const flat = name.replace(/\s*·\s*/, " "), lc = flat.toLowerCase();
    const hit = st.data.dishes.find((d) => dishName(d).replace(" · ", " ").toLowerCase() === lc);
    if (hit) return { id: hit.id, isNew: false };
    // A sauce on the side isn't a dish: it goes in that dish's "With" box.
    if (/ sauce$/i.test(flat)) return { sauce: true };
    const base = [...st.data.bases].sort((a, b) => b.name.length - a.name.length)
      .find((b) => lc === b.name.toLowerCase() || lc.startsWith(b.name.toLowerCase() + " "));
    if (base) { const rest = flat.slice(base.name.length).trim(); return { id: ensureDish(base.id, rest ? ensureAngle(rest) : null), isNew: true }; }
    const [bn, an] = name.split(/\s*·\s*/);
    return { id: ensureDish(addBase(bn), an ? ensureAngle(an) : null), isNew: true, newBase: true };
  }
  function parseDate(s) {
    s = s.trim(); if (!s) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (!m) return undefined;
    const y = m[3].length === 2 ? "20" + m[3] : m[3];
    return `${y}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  }

  // ---------- routing ----------
  function parseRoute() {
    const [path, qs] = location.hash.replace(/^#\/?/, "").split("?");
    const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
    let view = parts[0] || "pick";
    const OLD = { history: "#/journal", dishes: "#/journal?by=dish", log: "#/journal", catalog: "#/settings" };
    if (OLD[view]) { history.replaceState(null, "", OLD[view]); return parseRoute(); }
    return { view: VIEWS[view] ? view : "pick", id: parts[1] || "", q: Object.fromEntries(new URLSearchParams(qs || "")) };
  }
  const NAV_OF = { dish: "journal", angle: "journal" };

  document.addEventListener("toggle", (e) => { if (e.target.matches?.("[data-filters]")) st.filtersOpen = e.target.open; if (e.target.matches?.("[data-freezer]")) st.fz.open = e.target.open; }, true);
  // ---------- render ----------
  function renderStatus() {
    const c = cfg(), el = $("#status");
    if (st.dirty && !c.token) el.innerHTML = `<a class="dirty" href="#/settings">Only on this device · set up saving</a>`;
    else if (c.token && badToken()) el.innerHTML = `<a class="dirty" href="#/settings">${st.dirty ? "Not saved · " : ""}GitHub didn't take the token</a>`;
    else if (st.dirty && st.failed) el.innerHTML = `<span class="dirty">Not saved</span><button class="btn primary sm" data-act="save">Try again</button>`;
    else if (st.dirty || st.saving) el.innerHTML = `<span class="pill">Saving…</span>`;
    else el.innerHTML = c.token ? `<span class="pill ok">Synced</span>` : `<a class="pill" href="#/settings">Read-only</a>`;
  }
  function render() {
    st.route = parseRoute();
    const nav = NAV_OF[st.route.view] || st.route.view;
    document.querySelectorAll("header.site a[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === nav));
    VIEWS[st.route.view]();
    renderTray(); renderStatus();
  }
  const main = (html) => { $("#main").innerHTML = html; };
  const pagehead = (title, sub, extra = "") => `<header class="pagehead"><div><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ""}</div>${extra}</header>`;
  const chips = (list, cur, attr) => `<div class="chips">${list.map((t) => `<button class="chip ${cur === t ? "on" : ""}" ${attr}="${t}">${t}</button>`).join("")}</div>`;

  // ---------- freezer ----------
  // data.freezer = [{id, name, amount, state: raw|cooked, date, for: [base or dish ids it can become]}]
  const fzAge = (it) => it.date ? Math.max(0, S.toDay(todayISO()) - S.toDay(it.date)) : null;
  const fzLabel = (it) => [it.amount, it.name].filter(Boolean).join(" ") || "Unnamed";
  const fzWhen = (n) => n == null ? "no date" : ago(n).replace(" ago", "");
  const frozenHTML = (r) => r.frozen.length ? `<div class="frozen">In freezer: ${r.frozen.map((x) => `${esc(fzLabel(x.it))} (${fzWhen(x.age)})`).join(", ")}</div>` : "";
  const fzTarget = (id) => st.idx.bases[id] ? baseName(id) : st.idx.dishes[id] ? dishName(st.idx.dishes[id]) : id;
  const fzFind = (el) => (st.data.freezer || []).find((x) => x.id === el.closest("[data-fz]").dataset.fz);
  // Dish names, comma separated. A bare name ("Sausage") means every style of it.
  function fzParse(text) {
    const ids = [], bad = [];
    for (const n of text.split(",").map((x) => x.trim()).filter(Boolean)) {
      const b = st.data.bases.find((x) => slug(x.name) === slug(n)), d = !b && st.data.dishes.find((x) => slug(dishName(x)) === slug(n));
      if (b || d) ids.push((b || d).id); else bad.push(n);
    }
    return { ids: [...new Set(ids)], bad };
  }
  function freezerHTML() {
    const items = [...(st.data.freezer || [])].sort((a, b) => (fzAge(b) ?? -1) - (fzAge(a) ?? -1));
    const row = (it) => {
      const id = esc(it.id), heat = it.state === "cooked" && st.idx.dishes[it.reheat], goodFor = (it.for || []).map(fzTarget).join(", ");
      if (st.fz.editing === it.id) return `<li class="fzform" data-fz="${id}">
          <label class="field">What <input data-fk="name" value="${esc(it.name)}" placeholder="Pork ribs"></label>
          <label class="field">Amount <input data-fk="amount" value="${esc(it.amount)}" placeholder="2 racks"></label>
          <label class="field">State <select data-fk="state">${["raw", "cooked"].map((x) => `<option ${it.state === x ? "selected" : ""}>${x}</option>`).join("")}</select></label>
          <label class="field">Since <input type="date" data-fk="date" value="${esc(it.date)}"></label>
          ${it.state === "cooked" ? `<label class="field wide">Reheat and eat as <input data-fk="reheat" value="${esc(it.reheat ? fzTarget(it.reheat) : "")}" placeholder="The dish it is: Sausage · Indian. Blank if it isn't good on its own"></label>` : ""}
          <label class="field wide">Good for <input data-fk="for" value="${esc((it.for || []).map(fzTarget).join(", "))}" placeholder="Dishes, comma separated: Sausage, Steak · Picanha"></label>
          <div class="fzbtns"><button class="btn ghost sm" data-act="fzUsed">Remove</button><button class="btn primary sm" data-act="fzDone">Done</button></div></li>`;
      return `<li data-fz="${id}"><div><b>${esc(fzLabel(it))}</b>
          <div class="meta"><span class="${fzAge(it) >= 180 ? "old" : ""}">${fzWhen(fzAge(it))}</span><span>${esc(it.state)}</span>${heat ? `<span class="old">reheat &amp; eat</span>` : ""}${goodFor || !heat ? `<span>${goodFor ? "for " + esc(goodFor) : "no dishes set"}</span>` : ""}</div></div>
          ${heat ? `<button class="btn sm ${st.reheating.has(it.reheat) ? "primary" : ""}" data-act="fzReheat">Reheat</button>` : ""}<button class="btn ghost sm" data-act="fzEdit">Edit</button><button class="btn sm" data-act="fzUsed">Used up</button></li>`;
    };
    const oldest = items.find((it) => it.date);
    return `<details class="filters freezer" data-freezer ${st.fz.open ? "open" : ""}><summary>Freezer <b>${items.length}</b>${oldest ? `<span class="fzhint">oldest: ${esc(oldest.name)}, ${fzWhen(fzAge(oldest))}</span>` : ""}</summary>
        <ul class="fzlist">${items.map(row).join("")}</ul>
        <button class="btn sm" data-act="fzAdd">+ Add to freezer</button></details>`;
  }
  // On a recent cook day's form: freezer items that could have gone into what was cooked.
  function fzCheckHTML(s) {
    if (S.toDay(todayISO()) - S.toDay(s.date) > 14) return "";
    const hits = (st.data.freezer || []).filter((it) => (!it.date || it.date <= s.date) && s.dishes.some((id) => st.idx.dishes[id] && ((s.items || {})[id]?.reheated ? S.reheats(it, st.idx.dishes[id]) : S.uses(it, st.idx.dishes[id]))));
    return hits.length ? `<div class="fzcheck"><span class="caps">Used any of this from the freezer?</span><ul class="fzlist">${hits.map((it) => `<li data-fz="${esc(it.id)}"><div><b>${esc(it.name)}</b><div class="meta">${fzWhen(fzAge(it))}</div></div>
        <label class="field">Left <input data-fk="amount" value="${esc(it.amount)}" aria-label="Amount left"></label><button class="btn sm" data-act="fzUsed">Used up</button></li>`).join("")}</ul></div>` : "";
  }

  // Up next
  // Something cooked in the freezer already is this dish, so it's assumed to be a reheat, never a fresh cook, while it lasts.
  const canReheat = (d) => (st.data.freezer || []).some((it) => S.reheats(it, d));
  // Work to make a dish, given what's already picked for the cook and whether the smoker's going anyway.
  const picked = () => [...st.selected].map((id) => st.idx.dishes[id]).filter(Boolean);
  const workFor = (d) => S.workOf(d, st.data, st.idx, picked(), st.f.going);
  // Interest 0 takes a dish off the board; `all` keeps it (the By interest list).
  function scored({ all = false } = {}) {
    const f = st.f, q = f.q.trim().toLowerCase();
    return st.data.dishes
      .filter((d) => {
        const b = st.idx.bases[d.base] || {};
        if (b.type === "Sauce") return false;
        if (f.type !== "All" && b.type !== f.type) return false;
        if (f.maxHours !== "" && !canReheat(d) && b.hours != null && b.hours > +f.maxHours) return false;
        if (f.maxWork !== "" && !st.selected.has(d.id)) { const w = workFor(d).total; if (w != null && w > +f.maxWork) return false; }
        if (f.hideOvernight && !canReheat(d) && b.overnight) return false;
        if (q && !dishName(d).toLowerCase().includes(q)) return false;
        return true;
      })
      .map((d) => ({ d, ...S.scoreDish(d, st.data, f.asOf, st.idx) }))
      .filter((r) => all || r.interest > 0)
      .sort((a, b) => b.score - a.score || b.interest - a.interest);
  }
  // Up next: the board sorted by score (recency-decayed interest), or every dish sorted by interest.
  function renderPick() {
    const f = st.f, byInterest = st.route.q.by === "interest";
    const dimWord = { dish: "made it", base: "same base", angle: "same angle", protein: "same protein" };
    const nFilters = [f.type !== "All", f.maxHours !== "", f.maxWork !== "", f.going, f.hideOvernight, f.asOf !== todayISO()].filter(Boolean).length;
    const info = (r) => {
      const b = st.idx.bases[r.d.base] || {}, mine = st.cooks.dish[r.d.id] || [];
      const sm = summarize(mine), cover = sm.cover ? sm : summarize(st.cooks.base[r.d.base]);   // this angle's own photo first
      const last = r.lastAgo == null ? "Never made" : r.lastAgo === 0 ? "Made today" : `${ago(r.lastAgo)}`;
      const facts = canReheat(r.d) ? ["reheat"] : [b.hours != null ? `${b.hours}h` : null, b.overnight ? "overnight" : null, b.smoker ? null : "no smoker"].filter(Boolean);
      const w = workFor(r.d), adding = !st.selected.has(r.d.id) && (st.selected.size || f.going);
      if (w.total != null) facts.push(`${adding ? "+" : ""}${w.total} work`);
      const meta = `<span>${last}</span>${mine.length ? `<a href="${href.dish(r.d.base, r.d.angle || "_")}">${plural(mine.length, "cook")}</a>` : ""}${facts.map((x) => `<span>${esc(x)}</span>`).join("")}`;
      return { b, cover, meta, sel: st.selected.has(r.d.id) };
    };
    const nextHTML = (d) => nextOf(d) ? `<div class="next">Next time: ${esc(nextOf(d))}</div>` : "";
    const fmtI = (v) => String(v ?? "–");
    // Score (interest after recency) over interest; a dim interest is the base's default.
    const scoreHTML = (r, x) => `<span class="qscore" title="Score ${r.score.toFixed(2)}: interest ${r.interest} × ${Math.round(r.mult * 100)}% fresh${r.boost > 1 ? ` × ${r.boost.toFixed(2)} freezer` : ""}">
      <span class="qnum">${r.score.toFixed(1)}</span><span class="qof ${r.d.interest != null ? "" : "inh"}" title="${r.d.interest != null ? "Interest" : `Interest (${esc(x.b.name)}'s default)`}">/ ${fmtI(r.interest)}</span></span>`;
    const row = (r, n, showWhy) => {
      const x = info(r), own = r.d.interest != null;
      const why = !showWhy ? "" : r.reasons.slice(0, 3).map((y) => `<span>−${Math.round(y.hit * 100)}% ${dimWord[y.dim]}: ${esc(dishName(st.idx.dishes[y.dish]))}${y.with ? ` with ${esc(y.with)}` : ""}, ${y.ago}d</span>`).join("");
      const num = byInterest ? `<span class="lead"></span><span class="qnum ${own ? "" : "inh"}" title="${own ? "Interest" : `Interest (${esc(x.b.name)}'s default)`}">${fmtI(r.interestRaw)}</span>`
        : `<span class="lead"></span>${scoreHTML(r, x)}`;
      return `<li class="qrow ${x.sel ? "sel" : ""} ${r.interest === 0 ? "zero" : ""}" data-pick="${esc(r.d.id)}">
          <button class="qsel" aria-label="${x.sel ? "Unselect" : "Add to a cook"}">${x.sel ? "✓" : n}</button>
          <a class="qthumb" href="${href.dish(r.d.base, r.d.angle)}" tabindex="-1" aria-hidden="true">${coverHTML(x.cover, x.b.name || r.d.base)}</a>
          <div class="qmain">
            <div class="qline"><div class="dname">${dishHTML(r.d)}</div>${num}</div>
            <div class="meta">${x.meta}</div>
            ${frozenHTML(r)}${nextHTML(r.d)}
            ${why ? `<div class="why">${why}</div>` : ""}
          </div>
        </li>`;
    };
    const tools = `<div class="toolbar">
        <div class="chips seg"><a class="chip ${byInterest ? "" : "on"}" href="#/">Up next</a><a class="chip ${byInterest ? "on" : ""}" href="#/?by=interest">By interest</a></div>
        <input type="search" placeholder="Search dishes" data-f="q" value="${esc(f.q)}" class="grow"></div>
      <details class="filters" data-filters ${nFilters || st.filtersOpen ? "open" : ""}><summary>Filters${nFilters ? ` <b>${nFilters}</b>` : ""}</summary>
        <div class="toolbar">${chips(["All", ...PICK_TYPES], f.type, "data-type")}</div>
        <div class="toolbar">
          <label class="field">Cooking on <input type="date" data-f="asOf" value="${f.asOf}"></label>
          <label class="field">Max hrs <input type="number" min="0" step="0.5" data-f="maxHours" value="${f.maxHours}" class="num"></label>
          <label class="field">Max work <input type="number" min="1" step="1" data-f="maxWork" value="${f.maxWork}" class="num"></label>
          <label class="check"><input type="checkbox" data-f="going" ${f.going ? "checked" : ""}> Smoker's already going</label>
          <label class="check"><input type="checkbox" data-f="hideOvernight" ${f.hideOvernight ? "checked" : ""}> No overnight</label>
        </div></details>${freezerHTML()}`;
    const ideas = st.data.ideas ? `<p class="ideas"><span class="caps">Other ideas</span> ${esc(st.data.ideas)}</p>` : "";

    if (byInterest) {
      const all = scored({ all: true }).map((r) => ({ ...r, interestRaw: r.d.interest ?? st.idx.bases[r.d.base]?.interest ?? null }));
      all.sort((a, b) => (b.interestRaw ?? -1) - (a.interestRaw ?? -1) || dishName(a.d).localeCompare(dishName(b.d)));
      main(`${tools}
        <p class="sub">${plural(all.length, "dish", "dishes")}, highest interest first. Interest 0 keeps a dish off Up next. Dimmed numbers come from the dish's default; set one on the dish page or the rating page.</p>
        <ol class="queue">${all.map((r, i) => row(r, i + 1, false)).join("")}</ol>
        ${all.length ? "" : `<div class="empty">Nothing matches those filters.</div>`}${ideas}`);
      return;
    }
    const rows = scored(), [top, ...rest] = rows;
    let hero = "";
    if (top) {
      const x = info(top);
      hero = `<div class="qhero ${x.sel ? "sel" : ""}" data-pick="${esc(top.d.id)}">
        <a class="img" href="${href.dish(top.d.base, top.d.angle)}" tabindex="-1" aria-hidden="true">${x.cover.cover ? `<img src="photos/${enc(x.cover.cover)}" alt="">` : `<span class="ph">${esc((x.b.name || "?")[0])}</span>`}</a>
        <button class="qsel" aria-label="${x.sel ? "Unselect" : "Add to a cook"}">${x.sel ? "✓" : "+"}</button>
        <div class="over"><div><div class="kicker">Top of the board</div><div class="dname">${dishHTML(top.d)}</div><div class="meta">${x.meta}</div>${frozenHTML(top)}${nextHTML(top.d)}</div>${scoreHTML(top, x)}</div></div>`;
    }
    main(`${tools}${hero}
      ${rest.length ? `<h3 class="qhead caps"><span>Also on the board</span><span>Score / interest</span></h3>` : ""}
      <ol class="queue">${rest.map((r, i) => row(r, i + 2, true)).join("")}</ol>
      ${rows.length ? "" : `<div class="empty">Nothing matches those filters.</div>`}${ideas}`);
  }
  function renderTray() {
    const t = $("#tray");
    if (st.route.view !== "pick" || !st.selected.size) { t.hidden = true; return; }
    t.hidden = false;
    t.innerHTML = `<div class="wrap"><b>${st.selected.size} selected${(() => {
        const ds = picked(), n = ds.reduce((t, d, i) => t + (S.workOf(d, st.data, st.idx, ds.slice(0, i), st.f.going).total || 0), 0);
        return n ? ` · ${n} work` : "";
      })()}</b>
      <label class="field">Cooked on <input type="date" id="logDate" value="${st.logDate}"></label>
      <span class="spacer"></span>
      <button class="btn ghost" data-act="clearSel">Clear</button>
      <button class="btn primary" data-act="logSel">Log cook</button></div>`;
  }

  // Journal: every cook day (or every dish), with logging and editing in place
  function renderJournal() {
    const j = st.j, day = st.route.q.day, byDish = !day && st.route.q.by === "dish", q = j.q.trim().toLowerCase();
    const head = pagehead("Journal", "", `<button class="btn primary" data-act="newCook">+ Log a cook</button>`);
    const tools = day ? `<p class="crumbs"><a href="#/journal">← All cook days</a></p>` : `<div class="toolbar">
        <div class="chips seg"><a class="chip ${byDish ? "" : "on"}" href="#/journal">By day</a><a class="chip ${byDish ? "on" : ""}" href="#/journal?by=dish">By dish</a></div>
        <input type="search" placeholder="${byDish ? "Search dishes" : "Search dishes and notes"}" data-j="q" value="${esc(j.q)}" class="grow">
        ${chips(["All", ...TYPES], j.type, "data-jtype")}</div>`;
    if (byDish) { main(head + tools + dishTiles(q, j.type)); return; }
    const days = [];
    for (const s of [...st.data.log].sort((a, b) => b.date.localeCompare(a.date))) {
      if (day && s.date !== day) continue;
      if (s.id === st.editing) { days.push({ s, hits: null }); continue; }
      const typed = s.dishes.filter((id) => st.idx.dishes[id] && (j.type === "All" || st.idx.bases[st.idx.dishes[id].base]?.type === j.type));
      let hits = new Set(typed.filter((id) => !q || [dishName(st.idx.dishes[id]), (s.items || {})[id]?.notes, ...((s.items || {})[id]?.with || [])].join(" ").toLowerCase().includes(q)));
      // A match only in the day note counts the whole day.
      if (q && !hits.size && (s.note || "").toLowerCase().includes(q)) hits = new Set(typed);
      const noteOnly = q && j.type === "All" && !s.dishes.length && (s.note || "").toLowerCase().includes(q);
      if (day || hits.size || noteOnly || (!q && j.type === "All")) days.push({ s, hits });
    }
    const filtered = !day && !!(q || j.type !== "All");
    const years = [...new Set(days.map((x) => x.s.date.slice(0, 4)))];
    const nPhotos = days.reduce((t, x) => t + (x.s.photos || []).length, 0);
    const sub = day ? "" : `<p class="sub">${plural(days.filter((x) => x.s.dishes.length).length, "cook day")} · ${plural(days.reduce((t, x) => t + (filtered && x.hits ? x.hits.size : x.s.dishes.length), 0), "dish", "dishes")} · ${plural(nPhotos, "photo")}</p>`;
    main(`${head}${tools}${sub}
      ${years.map((y) => {
        const ds = days.filter((x) => x.s.date.startsWith(y));
        return `<section class="year">${day ? "" : `<h3 class="sechead">${y}<small>${plural(ds.length, "cook day")}</small></h3>`}
          ${ds.map(({ s, hits }) => s.id === st.editing ? dayForm(s) : dayCard(s, filtered ? hits : null, !!day)).join("")}</section>`;
      }).join("") || `<div class="empty">Nothing matches.</div>`}`);
  }
  function dayCard(s, hits, withYear) {
    const n = (s.photos || []).length;
    return `<article class="card day" data-sess="${esc(s.id)}">
      <header class="dayhead"><a href="${href.day(s.date)}">${fmt(s.date, { weekday: "long", month: "long", day: "numeric", ...(withYear ? { year: "numeric" } : {}) })}</a>
        <span class="muted">${[s.dishes.length ? plural(s.dishes.length, "dish", "dishes") : "", n ? plural(n, "photo") : ""].filter(Boolean).join(" · ")}</span>
        <button class="btn ghost sm edit" data-act="editSess">Edit</button></header>
      ${stripHTML(s)}
      ${s.note ? `<p class="daynote">${esc(s.note)}</p>` : ""}
      <ul class="plates">${s.dishes.map((id) => {
        const d = st.idx.dishes[id], it = (s.items || {})[id] || {};
        return `<li class="${hits && !hits.has(id) ? "dim" : ""}">${gradeHTML(it.grade)}<div>
          <div class="dname">${d ? dishHTML(d) : esc(id)}${withHTML(it)}</div>${it.notes ? `<p class="pnotes">${esc(it.notes)}</p>` : ""}</div></li>`;
      }).join("")}</ul>
    </article>`;
  }
  // The same card as a form: date, day note, each dish's grade and notes, add a dish by name.
  function dayForm(s) {
    const names = [...st.data.dishes].map(dishName).sort((a, b) => a.localeCompare(b)), sauces = sauceNames();
    return `<article class="card day editing" data-sess="${esc(s.id)}">
      <header class="dayhead"><input type="date" data-k="date" value="${s.date}">
        <span class="spacer"></span>
        <button class="btn ghost sm" data-act="delSess">Delete day</button>
        <button class="btn primary sm" data-act="doneSess">Done</button></header>
      ${stripHTML(s)}
      <textarea data-k="note" rows="2" class="full" placeholder="Day note: occasion, weather, fire…">${esc(s.note)}</textarea>
      <div class="items">${s.dishes.map((id) => { const it = (s.items || {})[id] || {}; return `<div class="item" data-item="${esc(id)}">
        <div class="iname"><div class="dname">${st.idx.dishes[id] ? dishHTML(st.idx.dishes[id], false) : esc(id)}</div>
          <input data-ik="with" list="saucenames" value="${esc((it.with || []).join(", "))}" placeholder="With (side sauce)" aria-label="Served with">
          <label class="check"><input type="checkbox" data-ik="reheated" ${it.reheated ? "checked" : ""}> Reheated</label></div>
        <select data-ik="grade" aria-label="Grade"><option value="">Grade</option>${GRADES.map((g) => `<option ${it.grade === g ? "selected" : ""}>${g}</option>`).join("")}</select>
        <textarea data-ik="notes" rows="1" placeholder="Notes">${esc(it.notes || "")}</textarea>
        <button class="btn ghost sm" data-act="rmFromSess" data-id="${esc(id)}" title="Remove from this day" aria-label="Remove">✕</button></div>`; }).join("")}
        <div class="adddish"><input list="dishnames" data-add-dish placeholder="+ Add a dish: pick one, or type a new one like “Pork ribs Memphis”" class="grow">
          <datalist id="dishnames">${names.map((n) => `<option value="${esc(n)}">`).join("")}</datalist>
          <datalist id="saucenames">${sauces.map((n) => `<option value="${esc(n)}">`).join("")}</datalist></div></div>
      ${fzCheckHTML(s)}
    </article>`;
  }

  // Journal "By dish": a photo grid of every base, grouped by type, most-cooked first
  function dishTiles(q, type) {
    const sum = Object.fromEntries(st.data.bases.map((b) => [b.id, summarize(st.cooks.base[b.id])]));
    const tile = (b) => {
      const sm = sum[b.id];
      return `<a class="tile" href="${href.dish(b.id)}"><div class="cover">${coverHTML(sm, b.name)}</div>
        <div class="cap"><b>${esc(b.name)}</b><span>${plural(sm.n, "cook")}${sm.avg ? ` · avg ${sm.avg}` : ""}</span>
        <span class="muted">last ${fmt(sm.last, { month: "short", year: "numeric" })}</span></div></a>`;
    };
    const match = (b) => !q || b.name.toLowerCase().includes(q) || st.data.dishes.some((d) => d.base === b.id && dishName(d).toLowerCase().includes(q));
    const html = TYPES.filter((t) => type === "All" || t === type).map((t) => {
      const all = st.data.bases.filter((b) => b.type === t && match(b));
      const cooked = all.filter((b) => sum[b.id].n).sort((a, b) => sum[b.id].n - sum[a.id].n || a.name.localeCompare(b.name));
      const never = all.filter((b) => !sum[b.id].n).sort((a, b) => a.name.localeCompare(b.name));
      if (!all.length) return "";
      return `<section class="group"><h3 class="sechead">${TYPE_PLURAL[t]}<small>${cooked.length} cooked</small></h3>
        ${cooked.length ? `<div class="tiles">${cooked.map(tile).join("")}</div>` : ""}
        ${never.length ? `<p class="never"><span class="muted">Not cooked yet:</span> ${never.map((b) => `<a href="${href.dish(b.id)}">${esc(b.name)}</a>`).join(", ")}</p>` : ""}</section>`;
    }).join("");
    return html || `<div class="empty">Nothing matches.</div>`;
  }

  // One dish (all its angles) or one angle (across dishes): stats + every cook
  function renderCollection(kind) {
    const id = st.route.id, isDish = kind === "dish";
    const subject = isDish ? st.idx.bases[id] : st.idx.angles[id];
    if (!subject) { main(`<div class="empty">Not found. <a href="#/journal?by=dish">Back to dishes</a></div>`); return; }
    const sub = isDish ? st.route.q.angle : st.route.q.base;
    const all = (isDish ? st.cooks.base : st.cooks.angle)[id] || [];
    const keyOf = (e) => (isDish ? e.d.angle || "_" : e.d.base);
    const labelOf = (k) => (isDish ? (k === "_" ? "Plain" : angleName(k)) : baseName(k));
    const linkOf = (k) => (isDish ? href.dish(id, k) : href.angle(id, k));
    const groups = {};
    for (const e of all) (groups[keyOf(e)] ||= new Set()).add(e.s.date);
    const keys = Object.keys(groups).sort((a, b) => groups[b].size - groups[a].size || labelOf(a).localeCompare(labelOf(b)));
    const es = sub ? all.filter((e) => keyOf(e) === sub) : all;
    const sm = summarize(es), smAll = summarize(all);
    const days = [];
    for (const e of es) { const last = days[days.length - 1]; if (last && last.s === e.s) last.es.push(e); else days.push({ s: e.s, es: [e] }); }
    const facts = isDish
      ? [subject.type, (subject.proteins || []).join(" & "), subject.hours != null ? `${subject.hours}h cook` : null, subject.overnight ? "overnight" : null, subject.smoker === false ? "no smoker" : null]
      : ["Angle", `on ${plural(keys.length, "dish", "dishes")}`];
    const ofBase = isDish ? st.data.dishes.filter((d) => d.base === id) : [];
    const queueDish = !isDish ? null : sub ? st.idx.dishes[sub === "_" ? id : `${id}--${sub}`] : ofBase.length === 1 ? ofBase[0] : null;
    const tune = !isDish ? "" : queueDish
      ? `<div class="tune" data-dish="${esc(queueDish.id)}"><label class="field">Interest <input class="num" type="number" step="0.5" data-k="interest" value="${queueDish.interest ?? ""}" placeholder="${subject.interest ?? ""}"></label>
          <small class="muted">0 keeps it off Up next</small>
          <label class="field nexttime">Next time <textarea data-k="next" rows="1" placeholder="Ideas to try: wood, brine, technique…">${esc(queueDish.next || "")}</textarea></label>
          ${ofBase.length > 1 && subject.next ? `<p class="muted nexttime">Any ${esc(subject.name.toLowerCase())}: ${esc(subject.next)}</p>` : ""}</div>`
      : `<div class="tune" data-base="${esc(id)}"><label class="field">Interest <input class="num" type="number" step="0.5" data-k="interest" value="${subject.interest ?? ""}"></label>
          <small class="muted">Default for any style below left blank. 0 keeps one off Up next.</small>
          <div class="styles">${ofBase.map((d) => `<label class="field" data-dish="${esc(d.id)}">${esc(d.angle ? angleName(d.angle) : "Plain")} <input class="num" type="number" step="0.5" data-k="interest" value="${d.interest ?? ""}" placeholder="${subject.interest ?? ""}"></label>`).join("")}</div>
          <label class="field nexttime">Next time, any style <textarea data-k="next" rows="1" placeholder="Ideas to try: wood, brine, technique…">${esc(subject.next || "")}</textarea></label></div>`;
    const qs = queueDish ? S.scoreDish(queueDish, st.data, todayISO(), st.idx) : null;
    const stat = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
    const top = isDish ? href.dish(id) : href.angle(id);
    main(`<nav class="crumbs"><a href="#/journal?by=dish">Dishes</a><span>/</span>${sub ? `<a href="${top}">${esc(subject.name)}</a><span>/</span><b>${esc(labelOf(sub))}</b>` : `<b>${esc(subject.name)}</b>`}</nav>
      <header class="hero">
        <div class="cover">${coverHTML(sm.cover ? sm : smAll, subject.name)}</div>
        <div class="herotext">
          <h2>${esc(subject.name)}${sub ? ` <span class="angle">${esc(labelOf(sub))}</span>` : ""}</h2>
          <p class="facts">${facts.filter(Boolean).map(esc).join(" · ")}</p>
          <dl class="stats">
            ${stat("Cooks", sm.n)}
            ${stat("Average", sm.avg ? gradeHTML(sm.avg) : "–")}
            ${stat("Best", sm.best ? gradeHTML(sm.best) : "–")}
            ${stat("Last made", sm.last ? fmt(sm.last, { month: "short", day: "numeric", year: "numeric" }) : "never")}
            ${qs ? stat("Queue score", `${qs.score.toFixed(1)}<small> · ${Math.round(qs.mult * 100)}% fresh${qs.boost > 1 ? ` × ${qs.boost.toFixed(2)} freezer` : ""}</small>`) : ""}
          </dl>
          ${isDish && subject.notes ? `<p class="bnotes">${esc(subject.notes)}</p>` : ""}
          ${tune}
          ${isDish ? `<div class="tune" data-base="${esc(id)}"><label class="field">Hands-on work <input class="num" type="number" min="1" max="5" step="1" data-k="work" value="${subject.work ?? ""}"></label>
            <small class="muted">1 easy, 5 a project${S.workOf({ id: "", base: id }, st.data, st.idx).smoker ? `. Running the smoker adds ${S.workOf({ id: "", base: id }, st.data, st.idx).smoker}` : ""}</small></div>` : ""}
        </div>
      </header>
      ${keys.length > 1 || sub ? `<div class="toolbar"><div class="chips">
        <a class="chip ${sub ? "" : "on"}" href="${top}">All <small>${smAll.n}</small></a>
        ${keys.map((k) => `<a class="chip ${sub === k ? "on" : ""}" href="${linkOf(k)}">${esc(labelOf(k))} <small>${groups[k].size}</small></a>`).join("")}
      </div></div>` : ""}
      ${isDish && sub && sub !== "_" ? `<p class="xlink"><a href="${href.angle(sub)}">${esc(angleName(sub))} on anything →</a></p>` : ""}
      ${!isDish && sub ? `<p class="xlink"><a href="${href.dish(sub)}">Every ${esc(baseName(sub))} cook →</a></p>` : ""}
      <section class="timeline">${days.map(({ s, es }) => {
        const mine = new Set(es.map((e) => e.d.id));
        const others = s.dishes.filter((x) => !mine.has(x)).map((x) => st.idx.dishes[x]).filter(Boolean);
        const pics = photosFor(s, [...mine]), rest = (s.photos || []).length - pics.length;
        return `<article class="entry">
          <a class="when" href="${href.day(s.date)}"><b>${fmt(s.date, { month: "short", day: "numeric" })}</b><span>${s.date.slice(0, 4)}</span></a>
          <div class="card ebody">
            <ul class="plates">${es.map((e) => `<li>${gradeHTML(e.it.grade)}<div>
              <div class="dname">${isDish
                ? (e.d.angle ? `<a class="angle solo" href="${href.dish(id, e.d.angle)}">${esc(angleName(e.d.angle))}</a>` : `<span class="name">${esc(subject.name)}</span>`)
                : `<a class="name" href="${href.dish(e.d.base)}">${esc(baseName(e.d.base))}</a>`}${withHTML(e.it)}</div>
              ${e.it.notes ? `<p class="pnotes">${esc(e.it.notes)}</p>` : ""}</div></li>`).join("")}</ul>
            ${s.note ? `<p class="daynote">${esc(s.note)}</p>` : ""}
            ${others.length ? `<p class="also"><span class="muted">Also cooked:</span> ${others.map((d) => `<a href="${href.dish(d.base)}">${esc(dishName(d))}</a>`).join(", ")}</p>` : ""}
            ${stripHTML(s, pics)}
            ${rest ? `<p class="also"><a href="${href.day(s.date)}">${plural(rest, "more photo")} from this day →</a></p>` : ""}
          </div></article>`;
      }).join("") || `<div class="empty">No cooks logged yet.</div>`}</section>`);
  }

  // Settings > Dishes: bases, angles, dishes, interest, bulk import
  function catalogHTML() {
    const bases = [...st.data.bases].sort((a, b) => a.name.localeCompare(b.name));
    const angles = [...st.data.angles].sort((a, b) => a.name.localeCompare(b.name));
    const dishes = [...st.data.dishes].sort((a, b) => dishName(a).localeCompare(dishName(b)));
    const used = new Set(st.data.log.flatMap((s) => s.dishes));
    const R = ratingsRound(), nR = Object.keys(R?.v || {}).length + Object.keys(R?.added || {}).filter((k) => !(k in (R?.v || {}))).length;
    const applied = R && ls.get("sq.ratings.applied") === R.updated;
    return `<h3 class="sechead" id="dishes">Dishes</h3>
      <div class="card"><h3>Rate every dish</h3>
        <p class="help">Go through every dish and style, decide what's its own idea, and set interest. Works offline once you've opened it.</p>
        <div class="toolbar tight"><a class="btn primary" href="rate.html">Open the rating page</a>
        ${nR ? `<button class="btn" data-act="applyRatings">${applied ? "Apply again" : "Apply ratings"} (${nR})</button>` : ""}</div>
        ${nR && applied ? `<p class="help" style="margin-top:8px">Applied. Press Save to GitHub to keep them.</p>` : ""}</div>
      <div class="card"><h3>Other ideas</h3>
        <p class="help">Things to try that don't belong to any dish (a wood, a new piece of equipment). Shown under Up next. A side sauce or a tweak always goes on the dishes it's for: their page, under Next time.</p>
        <textarea id="ideas" rows="2" class="full" placeholder="e.g. make a soy mustard sauce · try post oak">${esc(st.data.ideas || "")}</textarea></div>
      <div class="card"><h3>Add a dish</h3>
        <p class="help">A dish is a base plus an optional angle. It starts at the base's interest score; override it in the table below.</p>
        <div class="toolbar tight">
          <select id="newBase">${bases.map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join("")}</select>
          <select id="newAngle"><option value="">No angle</option>${angles.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join("")}</select>
          <button class="btn primary" data-act="addDish">Add</button>
        </div></div>

      <div class="card"><h3>Bulk add / import history</h3>
        <p class="help">One per line: <code>Base | Angle | dates</code>. Angle and dates are optional; dates can be 2026-05-03 or 5/3/26, comma-separated. New angles are created; dated lines are added to the log (replacing that day's plain placeholder for the same base).</p>
        <textarea id="bulk" rows="4" class="full" placeholder="Pork ribs | Memphis rub | 5/3/26, 8/1/26&#10;Chicken | Alabama white | 9/6/26&#10;Tri tip | Bordelaise"></textarea>
        <div class="toolbar tight"><button class="btn primary" data-act="bulk">Import</button></div></div>

      <div class="card"><h3>Dishes <small class="muted">${dishes.length}</small></h3>
        <p class="help">Blank interest = use the base's score. Interest 0 keeps a dish off Up next.</p>
        <div class="scroll"><table><tr><th>Dish</th><th>Interest</th><th>Notes</th><th></th></tr>
        ${dishes.map((d) => `<tr data-dish="${esc(d.id)}"><td class="dname">${dishHTML(d)}</td>
          <td><input class="num" type="number" step="0.5" data-k="interest" value="${d.interest ?? ""}" placeholder="${st.idx.bases[d.base]?.interest ?? ""}"></td>
          <td><input data-k="notes" value="${esc(d.notes)}"></td>
          <td>${used.has(d.id) ? "" : `<button class="btn ghost sm" data-act="delDish" title="Delete" aria-label="Delete">✕</button>`}</td></tr>`).join("")}
        </table></div></div>

      <div class="card"><h3>Bases <small class="muted">${bases.length}</small></h3>
        <p class="help">The main thing being cooked. Proteins drive the "same protein" decay; comma-separate for mixed dishes.</p>
        <div class="scroll"><table><tr><th>Name</th><th>Type</th><th>Proteins</th><th>Interest</th><th>Hrs</th><th>Work</th><th>Smoker</th><th>Overnight</th><th>Notes</th></tr>
        ${bases.map((b) => `<tr data-base="${esc(b.id)}">
          <td><input data-k="name" value="${esc(b.name)}" style="min-width:130px"></td>
          <td><select data-k="type">${TYPES.map((t) => `<option ${b.type === t ? "selected" : ""}>${t}</option>`).join("")}</select></td>
          <td><input data-k="proteins" value="${esc(b.proteins.join(", "))}" style="min-width:90px"></td>
          <td><input class="num" type="number" step="0.5" data-k="interest" value="${b.interest ?? ""}"></td>
          <td><input class="num" type="number" step="0.5" data-k="hours" value="${b.hours ?? ""}"></td>
          <td><input class="num" type="number" min="1" max="5" step="1" data-k="work" value="${b.work ?? ""}"></td>
          <td><input type="checkbox" data-k="smoker" ${b.smoker ? "checked" : ""}></td>
          <td><input type="checkbox" data-k="overnight" ${b.overnight ? "checked" : ""}></td>
          <td><input data-k="notes" value="${esc(b.notes)}" style="min-width:140px"></td></tr>`).join("")}
        </table></div>
        <div class="toolbar tight"><input id="newBaseName" placeholder="New base name"><button class="btn" data-act="addBase">Add base</button></div></div>

      <div class="card"><h3>Angles <small class="muted">${angles.length}</small></h3>
        <div class="tags">${angles.map((a) => `<span class="tag"><a href="${href.angle(a.id)}">${esc(a.name)}</a><button class="btn ghost sm" data-act="delAngle" data-id="${esc(a.id)}" aria-label="Delete">✕</button></span>`).join("")}</div>
        <div class="toolbar tight"><input id="newAngleName" placeholder="New angle"><button class="btn" data-act="addAngle">Add angle</button></div></div>`;
  }

  function renderSettings() {
    const c = cfg(), set = st.data.settings;
    const ghCard = `<div class="card"><h3>Saving to GitHub</h3>
        <p class="help">The site reads and writes <code>data.json</code> in this repo. Use a fine-grained personal access token with access to just this repo and <b>Contents: Read and write</b>. It's stored only in this browser.</p>
        <div class="grid2 form">
          <label class="field">Owner <input id="cOwner" value="${esc(c.owner || "")}"></label>
          <label class="field">Repo <input id="cRepo" value="${esc(c.repo || "")}"></label>
          <label class="field">Branch <input id="cBranch" value="${esc(c.branch || "main")}"></label>
          <label class="field">Token <input id="cToken" type="password" value="${esc(c.token || "")}"></label>
        </div>
        <div class="toolbar tight"><button class="btn primary" data-act="saveCfg">Save settings & reload</button></div></div>
      <div class="card"><h3>Backup</h3><div class="toolbar tight">
        <button class="btn" data-act="download">Download data.json</button>
        <label class="btn">Upload data.json<input type="file" id="upload" accept=".json" hidden></label>
        ${st.dirty ? `<button class="btn" data-act="discard">Discard unsaved changes</button>` : ""}</div>
        <p class="help" style="margin-top:10px">Changes made on this phone that never reached GitHub (unsaved edits, ones set aside as made on an older copy, ratings): copy them all and paste them to Claude. Your token is never included.</p>
        <div class="toolbar tight"><button class="btn" data-act="phoneCopy">Copy everything not saved yet</button></div><div id="phoneOut"></div></div>`;
    main(`${pagehead("Settings", "", `<nav class="jump"><a href="#/settings" data-jump="saving">Saving</a><a href="#/settings" data-jump="dishes">Dishes</a><a href="#/settings" data-jump="scoring">Scoring</a></nav>`)}
      <h3 class="sechead" id="saving">Saving</h3>
      ${ghCard}
      ${catalogHTML()}
      <h3 class="sechead" id="scoring">Scoring</h3>
      <div class="card"><h3>How the decay works</h3>
        <p class="help">Score = interest × freshness. Each past cook day knocks freshness down by its strongest match below: <b>weight × e<sup>−days/τ</sup></b>. Weight is how big the hit is the day you cook it (1 = drops to zero). τ is how slowly it fades (half-life ≈ 0.69 × τ). Hits from different days multiply.</p>
        <div class="grid2">${Object.entries(set.dims).map(([k, v]) => `<div class="dim" data-dim="${k}">
          <h4>${esc(v.label)}</h4><p class="help">${DIM_HELP[k]}</p>
          <label>Weight <input type="number" step="0.05" min="0" max="1" data-k="weight" value="${v.weight}"></label>
          <label>τ (days) <input type="number" step="1" min="1" data-k="tau" value="${v.tau}"></label>
          <small class="muted">Half gone after ~${Math.round(v.tau * Math.LN2)} days</small></div>`).join("")}</div>
        <label class="check" style="margin-top:12px"><input type="checkbox" id="leftProt" ${set.leftoversCountForProtein ? "checked" : ""}> Leftovers count toward "same protein"</label>
      </div>`);

  }

  const VIEWS = {
    pick: renderPick, journal: renderJournal, dish: () => renderCollection("dish"),
    angle: () => renderCollection("angle"), settings: renderSettings,
  };

  // ---------- photo viewer ----------
  function openLightbox(img) {
    const gal = img.closest("[data-gallery]"), list = gal ? [...gal.querySelectorAll("img[data-full]")] : [img];
    let i = Math.max(0, list.indexOf(img)), x0 = null;
    const lb = document.createElement("div"); lb.className = "lightbox";
    const show = () => {
      const cur = list[i];
      lb.innerHTML = `<figure><img src="${cur.dataset.full}" alt=""><figcaption>${esc(cur.dataset.cap || "")}${list.length > 1 ? ` <span>${i + 1} / ${list.length}</span>` : ""}</figcaption></figure>
        ${list.length > 1 ? `<button class="lb-nav prev" data-lb="-1" aria-label="Previous">‹</button><button class="lb-nav next" data-lb="1" aria-label="Next">›</button>` : ""}
        <button class="lb-close" aria-label="Close">×</button>`;
    };
    const step = (n) => { i = (i + n + list.length) % list.length; show(); };
    const close = () => { lb.remove(); document.removeEventListener("keydown", key); document.body.classList.remove("noscroll"); };
    const key = (e) => { if (e.key === "Escape") close(); else if (e.key === "ArrowRight") step(1); else if (e.key === "ArrowLeft") step(-1); };
    lb.addEventListener("click", (e) => { const s = e.target.closest("[data-lb]"); if (s) step(+s.dataset.lb); else if (!e.target.closest("figcaption")) close(); });
    lb.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; }, { passive: true });
    lb.addEventListener("touchend", (e) => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null; if (Math.abs(dx) > 40 && list.length > 1) { e.preventDefault(); step(dx < 0 ? 1 : -1); } });
    document.addEventListener("keydown", key); document.body.classList.add("noscroll");
    show(); document.body.append(lb);
  }

  // Fold the rating page's answers (localStorage "sq.ratings") into the catalog.
  // A number sets interest (creating the dish if new); "x" sets a cooked dish to 0 or drops an uncooked one.
  // Ratings from the rating page. Rounds before the 12/12/26 cleanup (no "built") were already applied and
  // name dishes that no longer exist, so they're never offered again.
  function ratingsRound() { const R = ls.get("sq.ratings"); return R && R.built ? R : null; }
  function applyRatings() {
    const R = ratingsRound(); if (!R) return;
    const used = new Set(st.data.log.flatMap((s) => s.dishes));
    const n = { made: 0, set: 0, zeroed: 0, dropped: 0 };
    const drop = (d) => {
      if (!d) return;
      if (used.has(d.id) || (!d.angle && !st.data.dishes.some((x) => x.base === d.base && x.angle))) { if (d.interest !== 0) n.zeroed++; d.interest = 0; }
      else { st.data.dishes = st.data.dishes.filter((x) => x !== d); n.dropped++; }
    };
    for (const [k, v] of Object.entries(R.v || {})) {
      const [bid, a] = k.split("|"), b = st.data.bases.find((x) => x.id === bid); if (!b) continue;
      if (a === "_") {
        const d = st.data.dishes.find((x) => x.id === bid);
        if (v === "x") drop(d); else { b.interest = v; if (d) d.interest = null; n.set++; }   // plain follows the base
        continue;
      }
      const aid = st.data.angles.find((x) => slug(x.name) === slug(a))?.id, d = aid && st.data.dishes.find((x) => x.id === `${bid}--${aid}`);
      if (!aid && !(k in (R.added || {}))) continue;   // a style merged away since the rating page was built
      if (v === "x") { drop(d); continue; }
      const id = ensureDish(bid, ensureAngle(a)); if (!d) n.made++;
      st.data.dishes.find((x) => x.id === id).interest = v; n.set++;
    }
    for (const k of Object.keys(R.added || {})) {   // added but left unrated: a dish at the base's interest
      if (k in (R.v || {})) continue;
      const [bid, a] = k.split("|"); if (!st.data.bases.some((x) => x.id === bid)) continue;
      const before = st.data.dishes.length; ensureDish(bid, ensureAngle(a)); n.made += st.data.dishes.length - before;
    }
    ls.set("sq.ratings.applied", R.updated); markDirty(); renderSettings();
    toast(`${n.made} new dishes, ${n.set} interests set, ${n.zeroed} set to 0, ${n.dropped} removed`);
  }

  // Everything this browser holds that isn't on GitHub (ratings rounds, the unsaved draft, a draft set aside
  // as stale), as changes against the copy on GitHub, to paste to Claude. Never sq.cfg (the token).
  function diffData(a, b) {
    const ch = [], js = JSON.stringify;
    for (const kind of ["bases", "dishes", "angles", "freezer"]) {
      const A = Object.fromEntries((a[kind] || []).map((x) => [x.id, x])), B = new Set((b[kind] || []).map((x) => x.id));
      for (const x of b[kind] || []) {
        const y = A[x.id];
        if (!y) { ch.push({ [kind]: x.id, added: x }); continue; }
        for (const f of new Set([...Object.keys(x), ...Object.keys(y)])) if (js(x[f]) !== js(y[f])) ch.push({ [kind]: x.id, [f]: x[f] ?? null, was: y[f] ?? null });
      }
      for (const id of Object.keys(A)) if (!B.has(id)) ch.push({ [kind]: id, removed: true });
    }
    const L = Object.fromEntries((a.log || []).map((s) => [s.id, js(s)]));
    for (const s of b.log || []) if (L[s.id] !== js(s)) ch.push({ day: s.date, session: s });
    if (js(a.ideas) !== js(b.ideas)) ch.push({ ideas: b.ideas ?? null });
    return ch;
  }
  function phoneCopy() {
    const out = { kind: "bbq-phone", at: new Date().toISOString(), ratings: {}, drafts: {} };
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i), r = k && k.startsWith("sq.ratings") && k !== "sq.ratings.applied" ? ls.get(k) : null;
      if (r && (Object.keys(r.v || {}).length || Object.keys(r.added || {}).length)) out.ratings[k] = { built: r.built, updated: r.updated, v: r.v, added: r.added };
    }
    const ref = st.remote || st.data;
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith("sq.draft.stale")) keys.push(k); }
    for (const [name, k] of [["unsaved", "sq.draft"], ...keys.sort().map((k) => ["setAside" + k.slice(14), k])]) {
      const dr = ls.get(k); if (dr?.data) out.drafts[name] = diffData(dr.orig || ref, dr.data);
    }
    const nR = Object.values(out.ratings).reduce((t, r) => t + Object.keys(r.v || {}).length, 0);
    const nD = Object.values(out.drafts).reduce((t, x) => t + x.length, 0);
    if (!nR && !nD) { toast("Nothing unsaved in this browser"); return; }
    const text = JSON.stringify(out, null, 1), msg = `Copied ${nR} ratings and ${nD} edits. Paste them to Claude.`;
    const show = () => { $("#phoneOut").innerHTML = `<p class="help">Select all of this and copy it:</p><textarea class="full" rows="8" readonly>${esc(text)}</textarea>`; };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => toast(msg), show); else show();
  }

  // Open a cook day as a form in the Journal (switching to it, with filters cleared so it shows).
  function openEditor(s) {
    if (!s) return;
    st.editing = s.id; st.j.q = ""; st.j.type = "All";
    if (location.hash !== "#/journal") location.hash = "#/journal"; else renderJournal();
    requestAnimationFrame(() => document.querySelector(`[data-sess="${s.id}"]`)?.scrollIntoView({ block: "start" }));
  }

  // ---------- events ----------
  addEventListener("hashchange", () => { if (!st.data) return; render(); if (!st.editing || st.route.view !== "journal") scrollTo(0, 0); });

  document.addEventListener("click", (e) => {
    const full = e.target.closest("img[data-full]");
    if (full) { openLightbox(full); return; }
    const jump = e.target.closest("[data-jump]");
    if (jump) { e.preventDefault(); document.getElementById(jump.dataset.jump)?.scrollIntoView({ behavior: "smooth" }); return; }
    if (e.target.closest("a[href]")) return;   // links navigate
    const jType = e.target.closest("[data-jtype]");
    if (jType) { st.j.type = jType.dataset.jtype; renderJournal(); return; }
    const typeBtn = e.target.closest("[data-type]");
    if (typeBtn) { st.f.type = typeBtn.dataset.type; renderPick(); return; }
    const pick = e.target.closest("[data-pick]");
    if (pick && st.route.view === "pick") {
      const id = pick.dataset.pick;
      if (st.selected.delete(id)) st.reheating.delete(id);
      else { st.selected.add(id); if (canReheat(st.idx.dishes[id])) st.reheating.add(id); }
      renderPick(); renderTray(); return;
    }
    const a = e.target.closest("[data-act]"); if (!a) return;
    const act = a.dataset.act;
    const row = (sel) => a.closest(sel);
    switch (act) {
      case "save": saveRemote(); break;
      case "applyRatings": applyRatings(); break;
      case "clearSel": st.selected.clear(); st.reheating.clear(); renderPick(); renderTray(); break;
      case "logSel": {
        st.logDate = $("#logDate").value || todayISO();
        const had = new Set(st.data.log.find((x) => x.date === st.logDate)?.dishes);
        logDishes(st.logDate, [...st.selected]);
        const s = st.data.log.find((x) => x.date === st.logDate);
        for (const id of st.reheating) if (!had.has(id) && s.dishes.includes(id)) (s.items[id] ||= {}).reheated = true;
        st.reheating.clear();
        st.selected.clear(); markDirty();
        openEditor(st.data.log.find((x) => x.date === st.logDate)); break;
      }
      case "newCook": {
        const today = todayISO();
        if (!st.data.log.some((x) => x.date === today)) { logDishes(today, []); markDirty(); }
        openEditor(st.data.log.find((x) => x.date === today)); break;
      }
      case "editSess": openEditor(st.data.log.find((x) => x.id === row("[data-sess]").dataset.sess)); break;
      case "doneSess": {
        const s = st.data.log.find((x) => x.id === st.editing);
        if (s && !s.dishes.length && !s.note && !(s.photos || []).length) { st.data.log = st.data.log.filter((x) => x !== s); markDirty(); }
        st.editing = null; renderJournal(); break;
      }
      case "addDish": {
        const id = ensureDish($("#newBase").value, $("#newAngle").value);
        markDirty(); renderSettings(); toast("Added " + dishName(st.idx.dishes[id])); break;
      }
      case "delDish": {
        const id = row("[data-dish]").dataset.dish;
        st.data.dishes = st.data.dishes.filter((d) => d.id !== id); markDirty(); renderSettings(); break;
      }
      case "addBase": {
        const name = $("#newBaseName").value.trim(); if (!name) return;
        if (st.data.bases.some((b) => b.id === slug(name))) { toast("Already exists"); return; }
        ensureDish(addBase(name), null); markDirty(); renderSettings(); toast("Added " + name); break;
      }
      case "addAngle": {
        const name = $("#newAngleName").value.trim(); if (!name) return;
        ensureAngle(name); markDirty(); renderSettings(); break;
      }
      case "delAngle": {
        const id = a.dataset.id;
        if (st.data.dishes.some((d) => d.angle === id)) { toast("Some dishes use this angle"); return; }
        st.data.angles = st.data.angles.filter((x) => x.id !== id); markDirty(); renderSettings(); break;
      }
      case "bulk": {
        const byName = Object.fromEntries(st.data.bases.map((b) => [b.name.toLowerCase(), b.id]));
        let nd = 0, nl = 0; const errs = [];
        for (const line of $("#bulk").value.split("\n")) {
          if (!line.trim()) continue;
          const [bn, an, ds] = line.split("|").map((x) => (x || "").trim());
          const bid = byName[bn.toLowerCase()];
          if (!bid) { errs.push(`unknown base "${bn}"`); continue; }
          const before = st.data.dishes.length;
          const id = ensureDish(bid, an ? ensureAngle(an) : null);
          nd += st.data.dishes.length - before;
          for (const raw of (ds || "").split(",")) {
            const d = parseDate(raw);
            if (d === undefined) errs.push(`bad date "${raw.trim()}"`);
            else if (d) { logDishes(d, [id]); nl++; }
          }
        }
        markDirty(); renderSettings();
        toast(`${nd} new dishes, ${nl} log entries` + (errs.length ? ` · skipped: ${errs.slice(0, 3).join("; ")}` : ""));
        break;
      }
      case "delSess": {
        const id = row("[data-sess]").dataset.sess;
        if (!confirm("Delete this cook day?")) return;
        st.data.log = st.data.log.filter((s) => s.id !== id); st.editing = null; markDirty(); renderJournal(); break;
      }
      case "rmFromSess": {
        const s = st.data.log.find((x) => x.id === row("[data-sess]").dataset.sess);
        s.dishes = s.dishes.filter((x) => x !== a.dataset.id); if (s.items) delete s.items[a.dataset.id];
        for (const [p, t] of Object.entries(s.photoTags || {})) { const left = t.filter((x) => x !== a.dataset.id); if (left.length) s.photoTags[p] = left; else delete s.photoTags[p]; }
        markDirty(); renderJournal(); break;
      }
      case "saveCfg": {
        ls.set("sq.cfg", { owner: $("#cOwner").value.trim(), repo: $("#cRepo").value.trim(), branch: $("#cBranch").value.trim() || "main", token: $("#cToken").value.trim() });
        init(); break;
      }
      case "download": {
        const blob = new Blob([JSON.stringify(st.data, null, 1)], { type: "application/json" });
        const u = URL.createObjectURL(blob), l = document.createElement("a");
        l.href = u; l.download = "data.json"; l.click(); URL.revokeObjectURL(u); break;
      }
      case "discard": ls.del("sq.draft"); st.dirty = false; init(); break;
      case "phoneCopy": phoneCopy(); break;
      case "fzAdd": {
        const id = "f-" + Date.now().toString(36);
        (st.data.freezer ||= []).push({ id, name: "", amount: "", state: "raw", date: todayISO(), for: [] });
        st.fz.editing = id; markDirty(); renderPick(); $(`[data-fz="${id}"] [data-fk="name"]`)?.focus(); break;
      }
      case "fzReheat": {   // pick the dish, to be logged as reheated
        const id = fzFind(a).reheat;
        if (st.reheating.delete(id)) st.selected.delete(id); else { st.reheating.add(id); st.selected.add(id); }
        renderPick(); renderTray(); break;
      }
      case "fzEdit": st.fz.editing = fzFind(a).id; renderPick(); break;
      case "fzDone": {
        const it = fzFind(a); st.fz.editing = null;
        if (!it.name && !it.amount) { st.data.freezer = st.data.freezer.filter((x) => x !== it); markDirty(); }
        renderPick(); break;
      }
      case "fzUsed": {
        const it = fzFind(a);
        if ((it.name || it.amount) && !confirm(`Take ${fzLabel(it)} off the freezer list?`)) return;
        st.data.freezer = st.data.freezer.filter((x) => x !== it); st.fz.editing = null; if (st.reheating.delete(it.reheat)) st.selected.delete(it.reheat); markDirty(); render(); break;
      }
    }
  });

  // Inputs: search boxes re-render their list (keeping focus); table edits just update data.
  const refocus = (sel, fn) => { const pos = $(sel).selectionStart; fn(); const q = $(sel); q.focus(); q.setSelectionRange(pos, pos); };
  document.addEventListener("input", (e) => {
    if (e.target.dataset.j === "q") { st.j.q = e.target.value; refocus('[data-j="q"]', renderJournal); return; }
    if (e.target.dataset.f === "q") { st.f.q = e.target.value; refocus('[data-f="q"]', renderPick); }
  });
  document.addEventListener("change", async (e) => {
    const t = e.target, k = t.dataset.k, fk = t.dataset.f;
    if (fk && fk !== "q") { st.f[fk] = t.type === "checkbox" ? t.checked : t.value; if (fk === "asOf" && t.value) st.logDate = t.value; renderPick(); return; }
    if (t.id === "upload" && t.files[0]) {
      try { st.data = JSON.parse(await t.files[0].text()); markDirty(); toast("Loaded"); render(); }
      catch { toast("That file isn't valid JSON"); }
      return;
    }
    if (t.dataset.fk) {
      const it = fzFind(t), f = t.dataset.fk;
      if (f === "for") { const r = fzParse(t.value); it.for = r.ids; if (r.bad.length) toast("No dish called " + r.bad.join(", ")); }
      else if (f === "reheat") {
        const r = fzParse(t.value), id = r.ids[0];
        if (id && st.idx.dishes[id]) it.reheat = id; else { delete it.reheat; if (t.value.trim()) toast("No dish called " + t.value.trim()); }
      }
      else it[f] = t.value.trim();
      if (f === "state") { markDirty(); renderPick(); return; }
      markDirty(); return;
    }
    if (t.dataset.ik) {
      const s = st.data.log.find((x) => x.id === t.closest("[data-sess]").dataset.sess), id = t.closest("[data-item]").dataset.item;
      s.items ||= {}; const it = (s.items[id] ||= {});
      if (t.dataset.ik === "reheated") {
        if (t.checked) it.reheated = true; else delete it.reheated;
        if (!Object.keys(it).length) delete s.items[id];
        markDirty(); renderJournal(); return;
      }
      const v = t.dataset.ik === "with" ? [...new Set(t.value.split(",").map((x) => x.trim()).filter(Boolean))] : t.value;
      if (v.length) it[t.dataset.ik] = v; else delete it[t.dataset.ik];
      if (!Object.keys(it).length) delete s.items[id];
      markDirty(); return;
    }
    if (t.id === "ideas") { if (t.value.trim()) st.data.ideas = t.value.trim(); else delete st.data.ideas; markDirty(); return; }
    if (t.id === "leftProt") { st.data.settings.leftoversCountForProtein = t.checked; markDirty(); return; }
    if ("addDish" in t.dataset && t.value.trim()) {
      const s = st.data.log.find((x) => x.id === t.closest("[data-sess]").dataset.sess);
      const r = dishFromName(t.value);
      if (r?.sauce) { toast("A side sauce goes in that dish's “With” box"); t.value = ""; return; }
      logDishes(s.date, [r.id]); markDirty(); renderJournal();
      if (r.isNew) toast(`New dish: ${dishName(st.idx.dishes[r.id])}` + (r.newBase ? " (set its type in Settings)" : ""));
      $(`[data-sess="${s.id}"] [data-add-dish]`)?.focus(); return;
    }
    if (!k) return;
    const numv = (v) => (v === "" ? null : +v);
    const dishRow = t.closest("[data-dish]"), baseRow = t.closest("[data-base]"), sessRow = t.closest("[data-sess]"), dimBox = t.closest("[data-dim]");
    if (dishRow) {
      const d = st.data.dishes.find((x) => x.id === dishRow.dataset.dish);
      d[k] = k === "interest" ? numv(t.value) : t.value;
      if (k === "next" && !d.next) delete d.next;
    } else if (baseRow) {
      const b = st.data.bases.find((x) => x.id === baseRow.dataset.base);
      if (k === "proteins") b.proteins = t.value.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
      else if (["interest", "hours", "work"].includes(k)) b[k] = numv(t.value);
      else if (["smoker", "overnight"].includes(k)) b[k] = t.checked;
      else b[k] = t.value;
      if (k === "next" && !b.next) delete b.next;
    } else if (sessRow) {
      const s = st.data.log.find((x) => x.id === sessRow.dataset.sess);
      s[k] = t.value;
      if (k === "date") { st.data.log.sort((a, b) => a.date.localeCompare(b.date)); markDirty(); renderJournal(); return; }
    } else if (dimBox) {
      st.data.settings.dims[dimBox.dataset.dim][k] = +t.value;
      markDirty(); renderSettings(); return;
    }
    markDirty();
    if (st.route.view === "dish") render();
  });

  // ---------- boot ----------
  async function init() {
    $("#main").innerHTML = `<div class="empty">Loading…</div>`;
    const draft = ls.get("sq.draft");
    let remote; st.failed = false;
    try { remote = await loadRemote(); }
    catch (e) {
      // Offline: fall back to the draft if there is one.
      if (!draft?.data) { $("#main").innerHTML = `<div class="empty">${esc(e.message)}</div>`; renderStatus(); return; }
    }
    st.dirty = false;
    if (remote) { st.data = remote; st.base = fingerprint(remote); st.remote = clone(remote); }
    if (draft) {
      if (draft.data && (!remote || draft.base === st.base)) { st.data = draft.data; st.base = draft.base; st.dirty = true; if (draft.orig) st.remote = clone(draft.orig); }
      else if (draft.data && draft.orig) {
        // Made on an older copy: carry the edits onto this one (a backup of the draft is kept too).
        stash(draft);
        const r = rebase(draft.orig, draft.data, remote);
        st.data = r.data; st.dirty = r.moved > 0;
        if (st.dirty) ls.set("sq.draft", { base: st.base, orig: st.remote, data: st.data }); else ls.del("sq.draft");
        setTimeout(() => toast(carriedMsg(r)), 300);
      } else {
        // Made on an older copy (or by an older version of the app): keep a backup, don't let it win.
        stash(draft); ls.del("sq.draft");
        toast("Unsaved edits were from an older copy of the log; dropped them");
      }
    }
    reindex(); render();
    if (st.dirty) autoSave(500);   // edits left from last time (say, the app closed before they saved)
  }
  init();
})();
