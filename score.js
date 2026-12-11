// Pure scoring logic. Works in the browser (window.BBQScore) and in Node (module.exports).
(function (root) {
  const DAY = 86400000;
  const toDay = (iso) => Math.round(Date.parse(iso + "T12:00:00Z") / DAY);

  // Which ways is past dish `o` similar to candidate dish `d`?
  function matches(d, o, baseOf, leftoversCount) {
    const out = [];
    if (o.id === d.id) { out.push("dish"); return out; }
    // Different sauces share the "Sauce" base but aren't the same idea, so only the angle links them.
    if (o.base === d.base && baseOf(d).type !== "Sauce") out.push("base");
    if (d.angle && o.angle === d.angle) out.push("angle");
    // Leftovers are the same meat cooked once, so by default they neither give nor take protein hits.
    const leftovers = baseOf(d).type === "Leftovers" || baseOf(o).type === "Leftovers";
    const pd = baseOf(d).proteins || [], po = baseOf(o).proteins || [];
    if ((!leftovers || leftoversCount) && pd.some((p) => po.includes(p))) out.push("protein");
    return out;
  }

  // Score one dish as of date `asOf` (YYYY-MM-DD).
  // Each past cook session takes ONE hit: the strongest similarity among the dishes cooked that day,
  //   hit = weight[dim] * exp(-daysAgo / tau[dim]).
  // Hits from different sessions multiply: score = interest * prod(1 - hit).
  // With only the "dish" dimension (weight 1, tau 65) this is exactly the old sheet formula.
  function scoreDish(d, data, asOf, idx) {
    const dims = data.settings.dims;
    const baseOf = (x) => idx.bases[x.base] || {};
    const interest = d.parked ? 0 : (d.interest ?? baseOf(d).interest ?? 0);
    const T = toDay(asOf);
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
      }
      if (best > 0) {
        mult *= 1 - Math.min(best, 1);
        if (best >= 0.03) reasons.push(why);
      }
    }
    reasons.sort((a, b) => b.hit - a.hit);
    return { score: interest * mult, interest, mult, lastAgo: last, reasons };
  }

  function index(data) {
    const idx = { bases: {}, dishes: {}, angles: {} };
    data.bases.forEach((b) => (idx.bases[b.id] = b));
    data.dishes.forEach((d) => (idx.dishes[d.id] = d));
    data.angles.forEach((a) => (idx.angles[a.id] = a));
    return idx;
  }

  const api = { scoreDish, index, matches, toDay };
  if (typeof module !== "undefined") module.exports = api;
  else root.BBQScore = api;
})(this);
