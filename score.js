// Pure scoring logic. Works in the browser (window.BBQScore) and in Node (module.exports).
(function (root) {
  const DAY = 86400000;
  const toDay = (iso) => Math.round(Date.parse(iso + "T12:00:00Z") / DAY);
  const slug = (s) => String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

  const madeFrom = (b, baseId) => !!b.leftoversOf && b.leftoversOf.split(",").some((x) => slug(x) === baseId);

  // Which ways is past dish `o` similar to candidate dish `d`?
  function matches(d, o, baseOf, leftoversCount) {
    const out = [];
    if (o.id === d.id) { out.push("dish"); return out; }
    // Different sauces share the "Sauce" base but aren't the same idea, so only the angle links them.
    if (o.base === d.base && baseOf(d).type !== "Sauce") out.push("base");
    // Bases in one family (sliced/crispy/burnt-ends belly) and leftovers made from a base (burnt ends ← brisket) count as that base, in both directions.
    else if ((baseOf(d).family && baseOf(d).family === baseOf(o).family) || madeFrom(baseOf(d), o.base) || madeFrom(baseOf(o), d.base)) out.push("base");
    if (d.angle && o.angle === d.angle) out.push("angle");
    // Leftovers are the same meat cooked once, so by default they neither give nor take protein hits.
    const leftovers = baseOf(d).type === "Leftovers" || baseOf(o).type === "Leftovers";
    const pd = baseOf(d).proteins || [], po = baseOf(o).proteins || [];
    if ((!leftovers || leftoversCount) && pd.some((p) => po.includes(p))) out.push("protein");
    return out;
  }

  // Freezer: each item lists what it can become in `for`, as base ids (any style) or dish ids (that style).
  // It multiplies those dishes' scores by 1.25 when it goes in, rising to 1.75 at 180 days. An undated
  // item stays at 1.25. Several items don't stack: the strongest counts.
  const FREEZER = { min: 0.25, max: 0.75, days: 180 };
  // A cooked item can also be the finished dish itself (`reheat` = its dish id). Reheating is just another
  // way to make that dish, so it raises the dish like any other item.
  const reheats = (it, d) => it.state === "cooked" && it.reheat === d.id;
  const uses = (it, d) => reheats(it, d) || (it.for || []).some((x) => x === d.id || x === d.base);
  function aged(it, T) {
    const age = it.date ? Math.max(0, T - toDay(it.date)) : null;
    return { it, age, boost: 1 + FREEZER.min + (FREEZER.max - FREEZER.min) * Math.min((age || 0) / FREEZER.days, 1) };
  }
  function freezerFor(d, data, asOf) {
    const T = toDay(asOf);
    const items = (data.freezer || []).filter((it) => uses(it, d)).map((it) => aged(it, T)).sort((a, b) => b.boost - a.boost);
    return { items, boost: items.length ? items[0].boost : 1 };
  }

  // Score one dish as of date `asOf` (YYYY-MM-DD).
  // Each past cook session takes ONE hit: the strongest similarity among the dishes cooked that day,
  //   hit = weight[dim] * exp(-daysAgo / tau[dim]).
  // Hits from different sessions multiply: score = interest * prod(1 - hit).
  // With only the "dish" dimension (weight 1, tau 65) this is exactly the old sheet formula.
  function scoreDish(d, data, asOf, idx) {
    const dims = data.settings.dims;
    const baseOf = (x) => idx.bases[x.base] || {};
    const interest = d.interest ?? baseOf(d).interest ?? 0;   // 0 = off the board
    const T = toDay(asOf);
    // A side sauce ("with Alabama white") counts as a same-angle hit for dishes with that angle.
    const angleSlug = d.angle && idx.angles[d.angle] ? slug(idx.angles[d.angle].name) : null;
    let mult = 1, last = null;
    const reasons = [];
    for (const s of data.log) {
      const ago = T - toDay(s.date);
      if (ago < 0) continue;
      let best = 0, why = null;
      for (const oid of s.dishes) {
        const o = idx.dishes[oid];
        if (!o) continue;
        if (o.id === d.id && (last === null || ago < last)) last = ago;
        for (const dim of matches(d, o, baseOf, data.settings.leftoversCountForProtein)) {
          const w = dims[dim].weight, tau = dims[dim].tau;
          if (!w || !tau) continue;
          const hit = w * Math.exp(-ago / tau);
          if (hit > best) { best = hit; why = { dim, dish: o.id, ago, hit }; }
        }
        const it = (s.items || {})[oid] || {}, sauces = it.with || [], ad = dims.angle;
        // A cook can also be tagged with extra angles it resembled (apricot jam belly ~ Sweet BBQ).
        if (d.angle && ad && ad.weight && ad.tau && o.id !== d.id && (it.angles || []).includes(d.angle)) {
          const hit = ad.weight * Math.exp(-ago / ad.tau);
          if (hit > best) { best = hit; why = { dim: "angle", dish: o.id, ago, hit }; }
        }
        if (angleSlug && ad && ad.weight && ad.tau && o.id !== d.id && sauces.some((w) => slug(w) === angleSlug)) {
          const hit = ad.weight * Math.exp(-ago / ad.tau);
          if (hit > best) { best = hit; why = { dim: "angle", dish: o.id, ago, hit, with: sauces.find((w) => slug(w) === angleSlug) }; }
        }
      }
      if (best > 0) {
        mult *= 1 - Math.min(best, 1);
        if (best >= 0.03) reasons.push(why);
      }
    }
    reasons.sort((a, b) => b.hit - a.hit);
    const frozen = freezerFor(d, data, asOf);
    return { score: interest * mult * frozen.boost, boost: frozen.boost, frozen: frozen.items, interest, mult, lastAgo: last, reasons };
  }

  // Work level (for filtering, never part of the score): hands-on work, set per base 1-5 as `work`, plus
  // running the smoker, which grows with the cook and is paid once however many things are on it.
  // Something you can reheat is 1 and needs no smoker.
  const smokerWork = (b) => !b.smoker ? 0 : b.overnight || b.hours > 8 ? 6 : b.hours == null ? 3 : b.hours > 4 ? 4 : b.hours > 1 ? 3 : 1;
  function partsOf(d, data, idx) {
    if ((data.freezer || []).some((it) => reheats(it, d))) return { hands: 1, smoker: 0 };
    const b = idx.bases[d.base] || {};
    return { hands: b.work ?? null, smoker: smokerWork(b) };
  }
  // `others`: dishes already picked for the same cook, whose fire this one shares. `going`: the smoker's on anyway.
  function workOf(d, data, idx, others = [], going = false) {
    const p = partsOf(d, data, idx), fire = Math.max(0, ...others.filter((o) => o.id !== d.id).map((o) => partsOf(o, data, idx).smoker));
    const smoker = going ? 0 : Math.max(0, p.smoker - fire);
    return { ...p, total: p.hands == null ? null : p.hands + smoker };
  }

  function index(data) {
    const idx = { bases: {}, dishes: {}, angles: {} };
    data.bases.forEach((b) => (idx.bases[b.id] = b));
    data.dishes.forEach((d) => (idx.dishes[d.id] = d));
    data.angles.forEach((a) => (idx.angles[a.id] = a));
    return idx;
  }

  const api = { scoreDish, workOf, freezerFor, uses, reheats, index, matches, toDay };
  if (typeof module !== "undefined") module.exports = api;
  else root.BBQScore = api;
})(this);
