"use strict";

// A 0–100 evidence rubric for the recommendation. It does not predict a sale outcome.
(() => {
  const dayMs = 86400000;
  const saleSources = new Set(["verified", "searched", "mixed", "seller"]);

  function quantile(sorted, fraction) {
    const position = (sorted.length - 1) * fraction;
    const lower = Math.floor(position);
    return sorted[lower] + (sorted[Math.ceil(position)] - sorted[lower]) * (position - lower);
  }

  function bounded(value, low, high) {
    return Math.max(low, Math.min(high, value));
  }

  function datedPrices(records, asOf, maxAge) {
    // Match the local calendar day used to select the studio's comparable sales.
    const today = asOf instanceof Date ? Date.UTC(asOf.getFullYear(), asOf.getMonth(), asOf.getDate()) / dayMs
      : Math.floor(new Date(asOf).getTime() / dayMs);
    const distinct = new Map();
    for (const row of records || []) {
      const day = row?.soldOn || row?.observedOn;
      if (!row?.url || !Number.isFinite(row.price) || row.price <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const age = today - Date.parse(day + "T00:00:00Z") / dayMs;
      if (Number.isFinite(age) && age >= 0 && age <= maxAge) {
        distinct.set(row.url, { price: row.price, age, kind: row.kind });
      }
    }
    return [...distinct.values()];
  }

  function score(percent, ...reasons) {
    const rounded = bounded(Math.round(percent), 0, 100);
    const level = rounded < 40 ? "low" : rounded < 80 ? "medium" : "high";
    return { percent: rounded, level, reasons, explanation: reasons.join(" ") };
  }

  const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

  function ageText(age) {
    const days = Math.round(age);
    return days === 0 ? "today" : days + (days === 1 ? " day ago" : " days ago");
  }

  function priceSpan(prices, noun) {
    const low = usd.format(prices[0]).replace(/\.00$/, ""), high = usd.format(prices.at(-1)).replace(/\.00$/, "");
    if (prices.length === 1) return "The " + noun + " was " + low + ".";
    return prices[0] === prices.at(-1) ? "All " + noun + "s were " + low + "." : "The " + noun + "s ranged from " + low + " to " + high + ".";
  }

  function agreementPenalty(prices) {
    if (prices.length < 2) return 0;
    const mid = quantile(prices, 0.5);
    const middleSpread = (quantile(prices, 0.75) - quantile(prices, 0.25)) / mid;
    const totalSpread = (prices.at(-1) - prices[0]) / mid;
    // The middle half measures typical variation; the full span still captures an isolated extreme.
    return bounded(Math.max(0, middleSpread - 0.05) * 38 + Math.max(0, totalSpread - 0.10) * 8, 0, 25);
  }

  function directSaleScore(rows, range, item) {
    const count = rows.length;
    if (count < 3) return score(0, count + (count === 1 ? " matching completed sale qualifies." : " matching completed sales qualify."), "This score requires three sales from the past 180 days.");
    const medianAge = quantile(rows.map(row => row.age).sort((a, b) => a - b), 0.5);
    const prices = rows.map(row => row.price).sort((a, b) => a - b);
    const dispersion = agreementPenalty(prices);
    // 20 for vetted sales, up to 30 for count, 25 for recency and 25 for price agreement.
    const countPoints = Math.min(30, 6 + 2 * count);
    const recentPoints = 25 * bounded((180 - medianAge) / 166, 0, 1);
    const searched = range.source === "searched" || rows.some(row => row.kind === "searched");
    const missing = [];
    if (searched && !item?.condition?.trim()) missing.push("condition");
    if (searched && !(item?.included || item?.accessories)?.trim()) missing.push("included accessories");
    const points = 20 + countPoints + recentPoints + 25 - dispersion - 8 * missing.length;
    const match = missing.length ? "Black Box assumed " + missing.join(" and ") + " for the search."
      : range.source === "verified" ? "The model, condition and included items match the saved sales."
      : range.source === "seller" ? "The seller confirmed the comparisons."
      : searched ? "Black Box used the reviewed details to find matching sales." : "The comparisons come from multiple sources.";
    return score(points, count + " matching sales. The median sale date was " + ageText(medianAge) + ".", priceSpan(prices, "sale price"), match);
  }

  function referenceScore(range, item, asOf) {
    const refs = datedPrices(range.references, asOf, 365);
    if (!refs.length) return score(0, "No dated reference price qualifies.", "Reference prices must be from the past year.");
    const model = range.source === "estimated-model";
    const retail = range.benchmarkType === "new-retail-anchor";
    // An exact model's conditional sales carry more weight than a new-retail or category proxy.
    const base = model ? (retail ? 40 : 53) : (retail ? 25 : 36);
    const age = quantile(refs.map(row => row.age).sort((a, b) => a - b), 0.5);
    const prices = refs.map(row => row.price).sort((a, b) => a - b);
    const dispersion = agreementPenalty(prices);
    const points = base + Math.min(10, 2 * refs.length) + 5 * (1 - age / 365) - dispersion * 0.35
      - (item?.condition?.trim() ? 0 : 3) - ((item?.included || item?.accessories)?.trim() ? 0 : 2);
    const family = range.benchmarkType === "model-family-sales";
    const noun = retail ? "new retail price" : "reference sale";
    const scope = model ? "this model" : family ? "this model family" : "similar items";
    const limitation = retail ? "The used estimate is half the reference new price."
      : family ? "The exact edition is unconfirmed." : "The estimate assumes a working item with the package described in the references.";
    return score(points, refs.length + " " + noun + (refs.length === 1 ? "" : "s") + " for " + scope + ".",
      priceSpan(prices, "reference price") + " The " + (refs.length === 1 ? "reference" : "median reference date") + " was " + ageText(age) + ".", limitation);
  }

  function limitedSaleScore(range, item, asOf) {
    // Only the pricing engine's accepted exact sales belong here. Reference links can describe different items.
    const supporting = Array.isArray(range.supportingSales)
      ? range.supportingSales.filter(row => row?.soldOn && saleSources.has(row.kind)) : [];
    const rows = datedPrices(supporting, asOf, 180);
    if (rows.length < 1 || rows.length > 2) return score(0, "This estimate requires one or two matching sales.", "The supplied comparisons fall outside that requirement.");
    const age = quantile(rows.map(row => row.age).sort((a, b) => a - b), 0.5);
    const prices = rows.map(row => row.price).sort((a, b) => a - b);
    const spread = agreementPenalty(prices);
    const searched = rows.some(row => row.kind === "searched");
    const missing = [];
    if (searched && !item?.condition?.trim()) missing.push("condition");
    if (searched && !(item?.included || item?.accessories)?.trim()) missing.push("included accessories");
    const research = range.origin === "price-check", photo = range.origin === "photo";
    const corroboration = research ? 5 : photo ? 2 : 0;
    const points = 25 + 7 * rows.length + 7 * (1 - age / 180) - spread * 0.3 - 4 * missing.length + corroboration;
    const single = rows.length === 1;
    const support = research ? "The Black Box price check agrees with the sale evidence."
      : photo ? "The estimate from Black Box identification agrees with the sale evidence."
      : "This sample gives a limited view of typical prices.";
    return score(points, single ? "One matching completed sale closed " + ageText(age) + "." : "Two matching completed sales. The median sale date was " + ageText(age) + ".",
      priceSpan(prices, "sale price"), support + (missing.length ? " The search assumed " + missing.join(" and ") + "." : ""));
  }

  function modelEstimateScore(range, item) {
    const asIs = range.source === "estimated-as-is";
    const researched = range.source === "estimated-researched" || (asIs && range.origin === "price-check");
    const base = asIs ? 14 : 22;
    const points = base + (researched ? 8 : 0) + (item?.model?.trim() ? 5 : 0) + (item?.condition?.trim() ? 3 : 0);
    const method = researched ? "The Black Box price check" : range.origin === "photo" ? "Black Box identification" : "Black Box";
    const details = [item?.model?.trim() && "model", item?.condition?.trim() && "condition"].filter(Boolean);
    const detailReason = details.length ? "The review specifies the " + details.join(" and ") + "." : "Model and condition are unspecified.";
    return score(points, method + (asIs ? " estimated the item as-is." : " estimated an asking price from the item details."),
      detailReason, asIs ? "No matching as-is sale backs this estimate." : "Matching completed sales are still unconfirmed.");
  }

  globalThis.scorePriceEvidence = function scorePriceEvidence(range, item, asOf = new Date()) {
    if (!range || range.source === "placeholder") return score(0, "No sale or reference price supports this amount.", "The editable $1 is a placeholder.");
    if (saleSources.has(range.source)) return directSaleScore(datedPrices(range.comparables, asOf, 180), range, item);
    if (range.source === "estimated-limited-sales") return limitedSaleScore(range, item, asOf);
    if (range.source === "estimated-model" || range.source === "estimated-category") return referenceScore(range, item, asOf);
    if (["estimated-ai", "estimated-researched", "estimated-as-is"].includes(range.source)) {
      return modelEstimateScore(range, item);
    }
    return score(0, "The pricing method is unknown.", "No sale or reference set was scored.");
  };

  globalThis.renderPriceConfidence = function renderPriceConfidence(range, item) {
    const panel = document.getElementById("price-confidence");
    panel.hidden = !range;
    if (!range) return;
    const result = globalThis.scorePriceEvidence(range, item);
    const label = { low: "Limited", medium: "Moderate", high: "Strong" }[result.level] + " evidence";
    panel.dataset.level = result.level;
    document.getElementById("confidence-score").textContent = result.percent + "%";
    const meter = document.getElementById("confidence-meter");
    meter.setAttribute("aria-valuenow", String(result.percent));
    meter.setAttribute("aria-valuetext", result.percent + "%, " + label.toLowerCase() + " for the Resellio recommended price");
    document.getElementById("confidence-fill").style.width = result.percent + "%";
    document.getElementById("confidence-note").textContent = label;
    const list = document.getElementById("confidence-reasons");
    list.replaceChildren(...result.reasons.map(reason => {
      const entry = document.createElement("li");
      entry.textContent = reason;
      return entry;
    }));
  };
})();
