/* Smoke Queue — app logic. Data lives in data.json in the GitHub repo; edits are kept as a local
   draft until you press "Save to GitHub", which commits data.json through the GitHub API. */
(() => {
  const S = window.BBQScore;
  const $ = (sel, el = document) => el.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const todayISO = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  const slug = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const ls = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
    del(k) { try { localStorage.removeItem(k); } catch {} },
  };
  const TYPES = ["Meat", "Side", "Dessert", "Leftovers"];
  const GRADES = ["A+", "A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D", "F", "N/A"];
  const gradeClass = (g) => (g && /^[A-F]/.test(g) ? "g-" + g[0] : "");
  const DIM_HELP = {
    dish: "You cooked this exact dish.",
    base: "Same main thing with a different angle (pork ribs Memphis vs. pork ribs Szechuan).",
    angle: "Same angle on something else (Memphis ribs vs. Memphis chicken).",
    protein: "Same animal (any pork vs. any pork).",
  };

  // ---------- state ----------
  const st = {
    data: null, idx: null, dirty: false, sha: null, tab: "pick", selected: new Set(),
    f: { asOf: todayISO(), type: "All", maxHours: "", hideOvernight: false, q: "", showParked: false },
    logDate: todayISO(),
    h: { base: "", protein: "", type: "All", q: "" },
  };
  const cfg = () => {
    const c = ls.get("sq.cfg") || {};
    if (!c.owner && location.hostname.endsWith(".github.io")) {
      c.owner = location.hostname.split(".")[0];
      c.repo = location.pathname.split("/").filter(Boolean)[0] || `${c.owner}.github.io`;
    }
    return { branch: "main", ...c };
  };
  const reindex = () => (st.idx = S.index(st.data));
  const dishName = (d) => {
    const b = st.idx.bases[d.base], a = d.angle && st.idx.angles[d.angle];
    return (b ? b.name : d.base) + (a ? " · " + a.name : "");
  };
  const dishHTML = (d) => {
    const b = st.idx.bases[d.base], a = d.angle && st.idx.angles[d.angle];
    return `<span class="name">${esc(b ? b.name : d.base)}</span>${a ? ` <span class="angle">· ${esc(a.name)}</span>` : ""}`;
  };

  function toast(msg) {
    const t = $("#toast"); t.textContent = msg; t.classList.add("show");
    clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), 2200);
  }
  function markDirty() { st.dirty = true; reindex(); ls.set("sq.draft", st.data); renderStatus(); }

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
      const j = await gh("GET");
      st.sha = j.sha;
      return JSON.parse(b64dec(j.content));
    }
    const r = await fetch("data.json?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) throw new Error("Couldn't load data.json");
    return r.json();
  }
  async function saveRemote() {
    const c = cfg();
    if (!c.token) { st.tab = "settings"; render(); toast("Add your GitHub token first"); return; }
    try {
      $("#status").innerHTML = "Saving…";
      const cur = await gh("GET");               // always use the latest sha
      const j = await gh("PUT", {
        message: `Update data (${todayISO()})`, branch: c.branch, sha: cur.sha,
        content: b64enc(JSON.stringify(st.data, null, 1) + "\n"),
      });
      st.sha = j.content.sha; st.dirty = false; ls.del("sq.draft");
      toast("Saved to GitHub");
    } catch (e) { toast(e.message); }
    renderStatus();
  }

  // ---------- data mutations ----------
  function ensureAngle(name) {
    const hit = st.data.angles.find((a) => a.name.toLowerCase() === name.toLowerCase());
    if (hit) return hit.id;
    const id = slug(name); st.data.angles.push({ id, name }); return id;
  }
  function ensureDish(baseId, angleId) {
    const id = angleId ? `${baseId}--${angleId}` : baseId;
    if (!st.data.dishes.find((d) => d.id === id))
      st.data.dishes.push({ id, base: baseId, angle: angleId || null, interest: null, notes: "", parked: false });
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
      }
      if (!s.dishes.includes(id)) s.dishes.push(id);
    }
    st.data.log.sort((a, b) => a.date.localeCompare(b.date));
  }
  function parseDate(s) {
    s = s.trim(); if (!s) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (!m) return undefined;
    const y = m[3].length === 2 ? "20" + m[3] : m[3];
    return `${y}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  }

  // ---------- render ----------
  function renderStatus() {
    const c = cfg(), el = $("#status");
    if (st.dirty) el.innerHTML = `<span class="dirty">● Unsaved</span><button class="btn primary" data-act="save">Save to GitHub</button>`;
    else el.innerHTML = c.token ? "Synced with GitHub" : "Read-only · set up saving in Settings";
  }
  function render() {
    document.querySelectorAll("nav button").forEach((b) => b.classList.toggle("on", b.dataset.tab === st.tab));
    ({ pick: renderPick, history: renderHistory, dishes: renderDishes, log: renderLog, settings: renderSettings })[st.tab]();
    renderTray(); renderStatus();
  }

  function scored() {
    const f = st.f, q = f.q.trim().toLowerCase();
    return st.data.dishes
      .filter((d) => {
        const b = st.idx.bases[d.base] || {};
        if (d.parked && !f.showParked) return false;
        if (f.type !== "All" && b.type !== f.type) return false;
        if (f.maxHours !== "" && b.hours != null && b.hours > +f.maxHours) return false;
        if (f.hideOvernight && b.overnight) return false;
        if (q && !dishName(d).toLowerCase().includes(q)) return false;
        return true;
      })
      .map((d) => ({ d, ...S.scoreDish(d, st.data, f.asOf, st.idx) }))
      .sort((a, b) => b.score - a.score || b.interest - a.interest);
  }

  function renderPick() {
    const f = st.f, rows = scored();
    const max = Math.max(1, ...rows.map((r) => r.interest));
    const dimWord = { dish: "made it", base: "same base", angle: "same angle", protein: "same protein" };
    $("#main").innerHTML = `
      <div class="controls">
        <label class="inline">Cooking on <input type="date" data-f="asOf" value="${f.asOf}"></label>
        <input type="search" placeholder="Search…" data-f="q" value="${esc(f.q)}" style="flex:1;min-width:120px">
      </div>
      <div class="controls">
        <div class="chips">${["All", ...TYPES].map((t) => `<button class="chip ${f.type === t ? "on" : ""}" data-type="${t}">${t}</button>`).join("")}</div>
        <label class="inline">Max hrs <input type="number" min="0" step="0.5" data-f="maxHours" value="${f.maxHours}" style="width:64px"></label>
        <label class="inline"><input type="checkbox" data-f="hideOvernight" ${f.hideOvernight ? "checked" : ""}> No overnight</label>
        <label class="inline"><input type="checkbox" data-f="showParked" ${f.showParked ? "checked" : ""}> Show parked</label>
      </div>
      <div class="list">${rows.map((r, i) => {
        const b = st.idx.bases[r.d.base] || {};
        const last = r.lastAgo == null ? "never made" : r.lastAgo === 0 ? "made today" : `made ${r.lastAgo}d ago`;
        const bits = [b.type, b.hours != null ? `${b.hours}h` : null, b.smoker ? null : "no smoker", b.overnight ? "overnight" : null, last, `interest ${r.interest}`].filter(Boolean);
        const why = r.reasons.slice(0, 3).map((x) => `<span>−${Math.round(x.hit * 100)}% ${dimWord[x.dim]}: ${esc(dishName(st.idx.dishes[x.dish]))}, ${x.ago}d</span>`).join("");
        return `<div class="row ${st.selected.has(r.d.id) ? "sel" : ""}" data-pick="${esc(r.d.id)}">
          <div class="rank">${st.selected.has(r.d.id) ? "✓" : i + 1}</div>
          <div><div>${dishHTML(r.d)}${r.d.parked ? ` <small style="color:var(--muted)">(parked)</small>` : ""}</div>
            <div class="meta">${bits.map(esc).join(" · ")}</div>${why ? `<div class="why">${why}</div>` : ""}</div>
          <div class="score"><b>${r.score.toFixed(1)}</b><small>${Math.round(r.mult * 100)}% fresh</small>
            <div class="bar"><i style="width:${(r.score / max) * 100}%"></i></div></div>
        </div>`;
      }).join("") || `<div class="empty">Nothing matches those filters.</div>`}</div>`;
  }

  function renderTray() {
    const t = $("#tray");
    if (st.tab !== "pick" || !st.selected.size) { t.hidden = true; return; }
    t.hidden = false;
    t.innerHTML = `<div class="wrap"><b>${st.selected.size} selected</b>
      <label class="inline">Cooked on <input type="date" id="logDate" value="${st.logDate}"></label>
      <button class="btn primary" data-act="logSel">Log cook</button>
      <button class="ghost" data-act="clearSel">Clear</button></div>`;
  }

  function renderDishes() {
    const bases = [...st.data.bases].sort((a, b) => a.name.localeCompare(b.name));
    const angles = [...st.data.angles].sort((a, b) => a.name.localeCompare(b.name));
    const dishes = [...st.data.dishes].sort((a, b) => dishName(a).localeCompare(dishName(b)));
    const used = new Set(st.data.log.flatMap((s) => s.dishes));
    $("#main").innerHTML = `
      <div class="card"><h2>Add a dish</h2>
        <p class="help">A dish is a base plus an optional angle. It starts at the base's interest score; override it in the table below.</p>
        <div class="controls">
          <select id="newBase">${bases.map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join("")}</select>
          <select id="newAngle"><option value="">— no angle —</option>${angles.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join("")}</select>
          <button class="btn primary" data-act="addDish">Add</button>
        </div></div>

      <div class="card"><h2>Bulk add / import history</h2>
        <p class="help">One per line: <code>Base | Angle | dates</code>. Angle and dates are optional; dates can be 2026-05-03 or 5/3/26, comma-separated. New angles are created; dated lines are added to the log (replacing that day's plain placeholder for the same base).</p>
        <textarea id="bulk" rows="5" style="width:100%" placeholder="Pork ribs | Memphis rub | 5/3/26, 8/1/26&#10;Chicken | Alabama white | 9/6/26&#10;Tri tip | Bordelaise"></textarea>
        <div style="margin-top:8px"><button class="btn primary" data-act="bulk">Import</button></div></div>

      <div class="card"><h2>Dishes (${dishes.length})</h2>
        <p class="help">Blank interest = use the base's score. Parked dishes score 0 and hide from Pick.</p>
        <div class="scroll"><table><tr><th>Dish</th><th>Interest</th><th>Parked</th><th>Notes</th><th></th></tr>
        ${dishes.map((d) => `<tr data-dish="${esc(d.id)}"><td>${dishHTML(d)}</td>
          <td><input class="n" type="number" step="0.5" data-k="interest" value="${d.interest ?? ""}" placeholder="${st.idx.bases[d.base]?.interest ?? ""}"></td>
          <td><input type="checkbox" data-k="parked" ${d.parked ? "checked" : ""}></td>
          <td><input data-k="notes" value="${esc(d.notes)}"></td>
          <td>${used.has(d.id) ? "" : `<button class="ghost" data-act="delDish" title="Delete">✕</button>`}</td></tr>`).join("")}
        </table></div></div>

      <div class="card"><h2>Bases (${bases.length})</h2>
        <p class="help">The main thing being cooked. Proteins drive the "same protein" decay; comma-separate for mixed dishes.</p>
        <div class="scroll"><table><tr><th>Name</th><th>Type</th><th>Proteins</th><th>Interest</th><th>Hrs</th><th>Smoker</th><th>Overnight</th><th>Notes</th></tr>
        ${bases.map((b) => `<tr data-base="${esc(b.id)}">
          <td><input data-k="name" value="${esc(b.name)}" style="min-width:130px"></td>
          <td><select data-k="type">${TYPES.map((t) => `<option ${b.type === t ? "selected" : ""}>${t}</option>`).join("")}</select></td>
          <td><input data-k="proteins" value="${esc(b.proteins.join(", "))}" style="min-width:90px"></td>
          <td><input class="n" type="number" step="0.5" data-k="interest" value="${b.interest ?? ""}"></td>
          <td><input class="n" type="number" step="0.5" data-k="hours" value="${b.hours ?? ""}"></td>
          <td><input type="checkbox" data-k="smoker" ${b.smoker ? "checked" : ""}></td>
          <td><input type="checkbox" data-k="overnight" ${b.overnight ? "checked" : ""}></td>
          <td><input data-k="notes" value="${esc(b.notes)}" style="min-width:140px"></td></tr>`).join("")}
        </table></div>
        <div class="controls" style="margin-top:10px"><input id="newBaseName" placeholder="New base name"><button class="btn" data-act="addBase">Add base</button></div></div>

      <div class="card"><h2>Angles (${angles.length})</h2>
        <div>${angles.map((a) => `<span class="tag">${esc(a.name)}<button class="ghost" data-act="delAngle" data-id="${esc(a.id)}">✕</button></span>`).join("")}</div>
        <div class="controls" style="margin-top:10px"><input id="newAngleName" placeholder="New angle"><button class="btn" data-act="addAngle">Add angle</button></div></div>`;
  }

  // Every dish ever cooked, newest first, with its grade, notes, the day's note and that day's photos.
  function historyRows() {
    const h = st.h, q = h.q.trim().toLowerCase(), rows = [];
    for (const s of [...st.data.log].sort((a, b) => b.date.localeCompare(a.date))) {
      for (const id of s.dishes) {
        const d = st.idx.dishes[id]; if (!d) continue;
        const b = st.idx.bases[d.base] || {}, it = (s.items || {})[id] || {};
        if (h.base && d.base !== h.base) continue;
        if (h.protein && !(b.proteins || []).includes(h.protein)) continue;
        if (h.type !== "All" && b.type !== h.type) continue;
        if (q && ![dishName(d), it.notes, s.note].join(" ").toLowerCase().includes(q)) continue;
        rows.push({ s, d, it });
      }
    }
    return rows;
  }
  function renderHistory() {
    const h = st.h, rows = historyRows();
    const cooked = new Set(st.data.log.flatMap((s) => s.dishes.map((id) => st.idx.dishes[id]?.base)));
    const bases = st.data.bases.filter((b) => cooked.has(b.id)).sort((a, b) => a.name.localeCompare(b.name));
    const proteins = [...new Set(bases.flatMap((b) => b.proteins || []))].sort();
    const graded = rows.filter((r) => GRADES.indexOf(r.it.grade) >= 0 && r.it.grade !== "N/A");
    const counts = GRADES.map((g) => [g, graded.filter((r) => r.it.grade === g).length]).filter(([, n]) => n);
    $("#main").innerHTML = `
      <div class="controls">
        <select data-h="base"><option value="">All dishes</option>${bases.map((b) => `<option value="${esc(b.id)}" ${h.base === b.id ? "selected" : ""}>${esc(b.name)}</option>`).join("")}</select>
        <select data-h="protein"><option value="">Any protein</option>${proteins.map((p) => `<option ${h.protein === p ? "selected" : ""}>${esc(p)}</option>`).join("")}</select>
        <input type="search" placeholder="Search notes…" data-h="q" value="${esc(h.q)}" style="flex:1;min-width:120px">
      </div>
      <div class="controls"><div class="chips">${["All", ...TYPES].map((t) => `<button class="chip ${h.type === t ? "on" : ""}" data-htype="${t}">${t}</button>`).join("")}</div></div>
      <p class="help" style="color:var(--muted);font-size:13px">${rows.length} cook${rows.length === 1 ? "" : "s"} across ${new Set(rows.map((r) => r.s.date)).size} days${counts.length ? " · " + counts.map(([g, n]) => `${g} ×${n}`).join(", ") : ""}</p>
      <div class="hist">${rows.map(({ s, d, it }) => `<div class="hcard">
        <div class="hhead">${it.grade ? `<span class="grade ${gradeClass(it.grade)}">${esc(it.grade)}</span>` : ""}<div>${dishHTML(d)}</div><span class="d">${s.date}</span></div>
        ${it.notes ? `<p class="hnotes">${esc(it.notes)}</p>` : ""}
        ${s.note ? `<div class="hday">${esc(s.note)}</div>` : ""}
        ${(s.photos || []).length ? `<div class="thumbs">${s.photos.map((p) => `<img loading="lazy" src="photos/thumb/${encodeURIComponent(p)}" data-full="photos/${encodeURIComponent(p)}" alt="">`).join("")}</div>` : ""}
      </div>`).join("") || `<div class="empty">Nothing matches.</div>`}</div>`;
  }

  function renderLog() {
    const sessions = [...st.data.log].sort((a, b) => b.date.localeCompare(a.date));
    const opts = [...st.data.dishes].sort((a, b) => dishName(a).localeCompare(dishName(b)))
      .map((d) => `<option value="${esc(d.id)}">${esc(dishName(d))}</option>`).join("");
    $("#main").innerHTML = `<div class="card"><h2>Cook log</h2>
      <p class="help">Each row is one cook day. A cook day takes a single hit on any dish: the strongest similarity among what you made.</p>
      <div class="controls"><input type="date" id="newSessDate" value="${todayISO()}"><button class="btn" data-act="addSess">New cook day</button></div>
      ${sessions.map((s) => `<div class="session" data-sess="${esc(s.id)}">
        <input type="date" class="d" data-k="date" value="${s.date}">
        <input data-k="note" value="${esc(s.note)}" placeholder="day note (occasion, weather, fire…)" style="flex:1;min-width:180px">
        <small style="color:var(--muted)">${(s.photos || []).length ? `📷 ${s.photos.length}` : ""}</small>
        <button class="ghost" data-act="delSess" title="Delete cook day">🗑</button>
        <div class="items">${s.dishes.map((id) => { const it = (s.items || {})[id] || {}; return `<div class="item" data-item="${esc(id)}">
          <div>${st.idx.dishes[id] ? dishHTML(st.idx.dishes[id]) : esc(id)}</div>
          <select data-ik="grade"><option value=""></option>${GRADES.map((g) => `<option ${it.grade === g ? "selected" : ""}>${g}</option>`).join("")}</select>
          <textarea data-ik="notes" rows="1" placeholder="notes">${esc(it.notes || "")}</textarea>
          <button class="ghost" data-act="rmFromSess" data-id="${esc(id)}" title="Remove">✕</button></div>`; }).join("")}
          <select data-act-change="addToSess" style="max-width:200px"><option value="">+ add dish…</option>${opts}</select></div></div>`).join("")}</div>`;
  }

  function renderSettings() {
    const c = cfg(), set = st.data.settings;
    $("#main").innerHTML = `
      <div class="card"><h2>How the decay works</h2>
        <p class="help">Score = interest × freshness. Each past cook day knocks freshness down by its strongest match below: <b>weight × e<sup>−days/τ</sup></b>. Weight is how big the hit is the day you cook it (1 = drops to zero). τ is how slowly it fades (half-life ≈ 0.69 × τ). Hits from different days multiply.</p>
        <div class="grid2">${Object.entries(set.dims).map(([k, v]) => `<div class="dim" data-dim="${k}">
          <h3>${esc(v.label)}</h3><p class="help" style="margin:0 0 6px">${DIM_HELP[k]}</p>
          <label>Weight <input type="number" step="0.05" min="0" max="1" data-k="weight" value="${v.weight}"></label>
          <label>τ (days) <input type="number" step="1" min="1" data-k="tau" value="${v.tau}"></label>
          <small style="color:var(--muted)">Half gone after ~${Math.round(v.tau * Math.LN2)} days</small></div>`).join("")}</div>
        <label class="inline" style="margin-top:10px"><input type="checkbox" id="leftProt" ${set.leftoversCountForProtein ? "checked" : ""}> Leftovers count toward "same protein"</label>
      </div>
      <div class="card"><h2>Saving to GitHub</h2>
        <p class="help">The site reads and writes <code>data.json</code> in this repo. Use a fine-grained personal access token with access to just this repo and <b>Contents: Read and write</b>. It's stored only in this browser.</p>
        <div class="grid2">
          <label class="inline">Owner <input id="cOwner" value="${esc(c.owner || "")}"></label>
          <label class="inline">Repo <input id="cRepo" value="${esc(c.repo || "")}"></label>
          <label class="inline">Branch <input id="cBranch" value="${esc(c.branch || "main")}"></label>
          <label class="inline">Token <input id="cToken" type="password" value="${esc(c.token || "")}"></label>
        </div>
        <div class="controls" style="margin-top:10px"><button class="btn primary" data-act="saveCfg">Save settings & reload</button></div></div>
      <div class="card"><h2>Backup</h2><div class="controls">
        <button class="btn" data-act="download">Download data.json</button>
        <label class="btn">Upload data.json<input type="file" id="upload" accept=".json" hidden></label>
        ${st.dirty ? `<button class="btn" data-act="discard">Discard unsaved changes</button>` : ""}</div></div>`;
  }

  // ---------- events ----------
  $("#nav").addEventListener("click", (e) => {
    const t = e.target.closest("button[data-tab]"); if (!t) return;
    st.tab = t.dataset.tab; render(); scrollTo(0, 0);
  });

  document.addEventListener("click", (e) => {
    const full = e.target.closest("img[data-full]");
    if (full) { const lb = document.createElement("div"); lb.className = "lightbox"; lb.innerHTML = `<img src="${full.dataset.full}" alt="">`; lb.onclick = () => lb.remove(); document.body.append(lb); return; }
    const hType = e.target.closest("[data-htype]");
    if (hType) { st.h.type = hType.dataset.htype; renderHistory(); return; }
    const typeBtn = e.target.closest("[data-type]");
    if (typeBtn) { st.f.type = typeBtn.dataset.type; renderPick(); return; }
    const pick = e.target.closest("[data-pick]");
    if (pick && st.tab === "pick") {
      const id = pick.dataset.pick;
      st.selected.has(id) ? st.selected.delete(id) : st.selected.add(id);
      renderPick(); renderTray(); return;
    }
    const a = e.target.closest("[data-act]"); if (!a) return;
    const act = a.dataset.act;
    const row = (sel) => a.closest(sel);
    switch (act) {
      case "save": saveRemote(); break;
      case "clearSel": st.selected.clear(); renderPick(); renderTray(); break;
      case "logSel": {
        st.logDate = $("#logDate").value || todayISO();
        logDishes(st.logDate, [...st.selected]);
        toast(`Logged ${st.selected.size} dish${st.selected.size > 1 ? "es" : ""} on ${st.logDate}`);
        st.selected.clear(); markDirty(); renderPick(); renderTray(); break;
      }
      case "addDish": {
        const id = ensureDish($("#newBase").value, $("#newAngle").value);
        markDirty(); renderDishes(); toast("Added " + dishName(st.idx.dishes[id])); break;
      }
      case "delDish": {
        const id = row("[data-dish]").dataset.dish;
        st.data.dishes = st.data.dishes.filter((d) => d.id !== id); markDirty(); renderDishes(); break;
      }
      case "addBase": {
        const name = $("#newBaseName").value.trim(); if (!name) return;
        const id = slug(name);
        if (st.data.bases.some((b) => b.id === id)) { toast("Already exists"); return; }
        st.data.bases.push({ id, name, type: "Meat", proteins: [], interest: 4, smokeHrs: null, hours: null, overnight: false, prepDays: null, smoker: true, leftoversOf: "", notes: "" });
        ensureDish(id, null); markDirty(); renderDishes(); toast("Added " + name); break;
      }
      case "addAngle": {
        const name = $("#newAngleName").value.trim(); if (!name) return;
        ensureAngle(name); markDirty(); renderDishes(); break;
      }
      case "delAngle": {
        const id = a.dataset.id;
        if (st.data.dishes.some((d) => d.angle === id)) { toast("Some dishes use this angle"); return; }
        st.data.angles = st.data.angles.filter((x) => x.id !== id); markDirty(); renderDishes(); break;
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
        markDirty(); renderDishes();
        toast(`${nd} new dishes, ${nl} log entries` + (errs.length ? ` · skipped: ${errs.slice(0, 3).join("; ")}` : ""));
        break;
      }
      case "addSess": logDishes($("#newSessDate").value || todayISO(), []); markDirty(); renderLog(); break;
      case "delSess": {
        const id = row("[data-sess]").dataset.sess;
        if (!confirm("Delete this cook day?")) return;
        st.data.log = st.data.log.filter((s) => s.id !== id); markDirty(); renderLog(); break;
      }
      case "rmFromSess": {
        const s = st.data.log.find((x) => x.id === row("[data-sess]").dataset.sess);
        s.dishes = s.dishes.filter((x) => x !== a.dataset.id); if (s.items) delete s.items[a.dataset.id]; markDirty(); renderLog(); break;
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
    }
  });

  // Inputs: filters re-render the list; table edits just update data (keeps focus).
  document.addEventListener("input", (e) => {
    const k = e.target.dataset.f;
    if (e.target.dataset.h === "q") { st.h.q = e.target.value; const pos = e.target.selectionStart; renderHistory(); const q = $('[data-h="q"]'); q.focus(); q.setSelectionRange(pos, pos); return; }
    if (k === "q") { st.f.q = e.target.value; const pos = e.target.selectionStart; renderPick(); const q = $('[data-f="q"]'); q.focus(); q.setSelectionRange(pos, pos); }
  });
  document.addEventListener("change", async (e) => {
    const t = e.target, k = t.dataset.k, fk = t.dataset.f;
    if (fk && fk !== "q") { st.f[fk] = t.type === "checkbox" ? t.checked : t.value; if (fk === "asOf" && t.value) st.logDate = t.value; renderPick(); return; }
    if (t.id === "upload" && t.files[0]) {
      try { st.data = JSON.parse(await t.files[0].text()); markDirty(); toast("Loaded — press Save to push it"); render(); }
      catch { toast("That file isn't valid JSON"); }
      return;
    }
    if (t.dataset.h && t.dataset.h !== "q") { st.h[t.dataset.h] = t.value; renderHistory(); return; }
    if (t.dataset.ik) {
      const s = st.data.log.find((x) => x.id === t.closest("[data-sess]").dataset.sess), id = t.closest("[data-item]").dataset.item;
      s.items ||= {}; const it = (s.items[id] ||= {});
      if (t.value) it[t.dataset.ik] = t.value; else delete it[t.dataset.ik];
      if (!Object.keys(it).length) delete s.items[id];
      markDirty(); return;
    }
    if (t.id === "leftProt") { st.data.settings.leftoversCountForProtein = t.checked; markDirty(); return; }
    if (t.dataset.actChange === "addToSess" && t.value) {
      const s = st.data.log.find((x) => x.id === t.closest("[data-sess]").dataset.sess);
      logDishes(s.date, [t.value]); markDirty(); renderLog(); return;
    }
    if (!k) return;
    const numv = (v) => (v === "" ? null : +v);
    const dishRow = t.closest("[data-dish]"), baseRow = t.closest("[data-base]"), sessRow = t.closest("[data-sess]"), dimBox = t.closest("[data-dim]");
    if (dishRow) {
      const d = st.data.dishes.find((x) => x.id === dishRow.dataset.dish);
      d[k] = k === "interest" ? numv(t.value) : k === "parked" ? t.checked : t.value;
    } else if (baseRow) {
      const b = st.data.bases.find((x) => x.id === baseRow.dataset.base);
      if (k === "proteins") b.proteins = t.value.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
      else if (["interest", "hours"].includes(k)) b[k] = numv(t.value);
      else if (["smoker", "overnight"].includes(k)) b[k] = t.checked;
      else b[k] = t.value;
    } else if (sessRow) {
      const s = st.data.log.find((x) => x.id === sessRow.dataset.sess);
      s[k] = t.value;
      if (k === "date") { st.data.log.sort((a, b) => a.date.localeCompare(b.date)); markDirty(); renderLog(); return; }
    } else if (dimBox) {
      st.data.settings.dims[dimBox.dataset.dim][k] = +t.value;
      markDirty(); renderSettings(); return;
    }
    markDirty();
  });

  // ---------- boot ----------
  async function init() {
    $("#main").innerHTML = `<div class="empty">Loading…</div>`;
    const draft = ls.get("sq.draft");
    try {
      if (draft) { st.data = draft; st.dirty = true; }
      else { st.data = await loadRemote(); st.dirty = false; }
    } catch (e) {
      $("#main").innerHTML = `<div class="empty">${esc(e.message)}</div>`; renderStatus(); return;
    }
    reindex(); render();
  }
  init();
})();
