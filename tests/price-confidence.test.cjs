const assert = require("node:assert/strict");
const test = require("node:test");
require("../web/price-confidence.js");

const asOf = "2026-12-01";
const complete = { model: "Reference model", condition: "Good", included: "Original case" };
const dated = days => new Date(Date.parse(asOf) - days * 86400000).toISOString().slice(0, 10);
const sales = (prices, age = 3, kind = "verified") => prices.map((price, index) => ({
  price, soldOn: dated(age), kind, url: "https://example.org/record/" + index
}));
const sold = rows => ({ source: "verified", comparables: rows });
const rate = (range, item = complete) => scorePriceEvidence(range, item, asOf);

test("vetted sales gain strength from larger samples, recent dates and tighter prices", () => {
  const few = rate(sold(sales([100, 100, 100])));
  assert.ok(few.percent < rate(sold(sales(Array(8).fill(100)))).percent);
  assert.ok(few.percent > rate(sold(sales([100, 100, 100], 165))).percent);
  assert.ok(few.percent > rate(sold(sales([75, 100, 125]))).percent);
  const tight = rate(sold(sales(Array(12).fill(100))));
  assert.equal(tight.percent, 100);
  assert.equal(tight.level, "high");
  assert.ok(tight.percent > rate(sold(sales([...Array(11).fill(100), 195]))).percent);
});

test("future, expired and duplicate sales cannot inflate sample strength", () => {
  const rows = sales([100, 101, 102]);
  rows[1].soldOn = dated(-1);
  rows[2].soldOn = dated(181);
  assert.equal(rate(sold(rows)).percent, 0);
  assert.equal(rate(sold([...Array(12).fill(rows[0])])).percent, 0);
  const oldest = sold(sales([100, 101, 102], 180));
  assert.equal(scorePriceEvidence(oldest, complete, new Date(2026, 11, 1, 23, 59)).percent, rate(oldest).percent);
});

test("searched sales lose strength for assumed condition and accessories", () => {
  const quote = { source: "searched", comparables: sales([115, 120, 121, 125], 2, "searched") };
  const baseline = rate(quote);
  assert.equal(baseline.percent - rate(quote, { condition: "Good" }).percent, 8);
  const missing = rate(quote, {});
  assert.equal(baseline.percent - missing.percent, 16);
  assert.match(missing.explanation, /assumed condition and included accessories/);
});

test("sales on a model, retail proxies, AI estimates and placeholders have distinct strength", () => {
  const refs = sales([49, 50, 51]);
  const model = rate({ source: "estimated-model", references: refs });
  const newRetail = rate({ source: "estimated-model", benchmarkType: "new-retail-anchor", references: refs });
  const category = rate({ source: "estimated-category", benchmarkType: "new-retail-anchor", references: refs });
  const ai = rate({ source: "estimated-ai" });
  const asIs = rate({ source: "estimated-as-is" });
  assert.ok(rate(sold(refs)).percent > model.percent && model.percent > newRetail.percent);
  assert.ok(newRetail.percent > category.percent && category.percent > ai.percent && ai.percent > asIs.percent);
  assert.equal(rate({ source: "placeholder", price: 1 }).percent, 0);
  assert.equal(rate({ source: "estimated-model", references: [] }).percent, 0);
  assert.ok(rate(sold(sales([1, 1, 1]))).percent > 0);
});

test("meter color tiers include their exact lower endpoints", () => {
  const benchmark = age => rate({ source: "estimated-category", benchmarkType: "used-sales", references: sales([100], age) });
  const scenarios = [
    [benchmark(292), 39, "low"], [benchmark(219), 40, "medium"],
    [rate(sold(sales([100, 100, 100], 34))), 79, "medium"], [rate(sold(sales([100, 100, 100], 27))), 80, "high"]
  ];
  for (const [result, percent, level] of scenarios) {
    assert.equal(result.percent, percent);
    assert.equal(result.level, level);
  }
});

test("a pricing-specific estimate has modest confidence and does not claim sale evidence", () => {
  const research = rate({ source: "estimated-researched", origin: "price-check", references: sales([50, 51]) });
  const photo = rate({ source: "estimated-ai", origin: "photo" });
  const brokenResearch = rate({ source: "estimated-as-is", origin: "price-check" });
  const brokenPhoto = rate({ source: "estimated-as-is", origin: "photo" });
  assert.ok(research.percent > photo.percent && research.percent < 40);
  assert.ok(brokenResearch.percent > brokenPhoto.percent && brokenResearch.percent < research.percent);
  assert.match(research.explanation, /price check.*completed sales are still unconfirmed/i);
  assert.match(brokenResearch.explanation, /price check.*as-is/i);
  assert.match(brokenPhoto.explanation, /Black Box identification.*as-is/i);
});

test("only vetted, dated supporting transactions raise a limited estimate's confidence", () => {
  const rows = sales([49, 51], 2, "searched");
  const limited = (supportingSales, origin, extra = {}) => rate({
    source: "estimated-limited-sales", supportingSales, origin, ...extra
  });
  const one = limited(rows.slice(0, 1));
  const pair = limited(rows);
  const withResearch = limited(rows, "price-check");
  const withPhoto = limited(rows, "photo");
  assert.ok(pair.percent > one.percent && withResearch.percent > withPhoto.percent && withPhoto.percent > pair.percent);
  assert.ok(withResearch.percent < rate(sold(sales([49, 50, 51]))).percent);
  assert.match(withResearch.explanation, /two matching completed sales.*price check agrees/i);
  assert.match(withPhoto.explanation, /estimate from Black Box identification agrees/i);
  assert.doesNotMatch(pair.explanation, /agrees/i);
  assert.ok(limited(sales([49, 51], 179)).percent < pair.percent);
  assert.ok(limited(sales([30, 70])).percent < pair.percent);
  assert.equal(limited(undefined, "price-check", { references: rows, comparables: rows }).percent, 0);
  assert.equal(limited([rows[0], rows[0]]).percent, one.percent);
  assert.equal(limited([{ ...rows[0], soldOn: "", observedOn: dated(2) }]).percent, 0);
  assert.equal(limited([{ ...rows[0], kind: "retail" }]).percent, 0);
  assert.equal(limited(sales([50], 181)).percent, 0);
});

test("conditional model-family comparisons disclose the unconfirmed edition", () => {
  const family = rate({ source: "estimated-category", benchmarkType: "model-family-sales", references: sales([80, 90]) });
  assert.ok(family.percent > 0 && family.percent < 80);
  assert.match(family.explanation, /model family.*edition is unconfirmed/i);
});

test("confidence reasons describe the actual count, age, prices and match limitations", () => {
  const exact = rate(sold(sales([81, 89, 95.50], 18)));
  assert.match(exact.reasons[0], /3 matching sales.*18 days ago/);
  assert.match(exact.reasons[1], /\$81 to \$95\.50?/);
  assert.match(exact.reasons[2], /model, condition and included items match/);
  const same = rate(sold(sales([1, 1, 1], 0)));
  assert.match(same.reasons[0], /today/);
  assert.match(same.reasons[1], /All sale prices were \$1/);
  const three = rate({ source: "searched", comparables: sales([74, 75, 76], 1, "searched") }, { condition: "Used" });
  assert.match(three.reasons[2], /assumed included accessories/);
  const retail = rate({ source: "estimated-category", benchmarkType: "new-retail-anchor", references: sales([20, 30], 52) });
  assert.match(retail.reasons.join(" "), /2 new retail prices for similar items.*\$20 to \$30.*52 days ago.*half the reference new price/);
  const limited = rate({ source: "estimated-limited-sales", supportingSales: sales([14], 5, "searched"), origin: "photo" }, {});
  assert.match(limited.reasons.join(" "), /One matching completed sale.*5 days ago.*\$14.*estimate from Black Box identification agrees.*assumed condition and included accessories/);
});

test("each pricing method explains the score in two or three distinct points", () => {
  for (const method of [sold([]), sold(sales([15, 17, 18])), { source: "estimated-limited-sales" },
    { source: "estimated-limited-sales", supportingSales: sales([21], 12, "searched") },
    { source: "estimated-model", references: sales([13, 18]) }, { source: "estimated-category" },
    { source: "estimated-as-is", origin: "photo" }, { source: "estimated-researched" }, { source: "estimated-ai" },
    { source: "placeholder", price: 1 }, { source: "unclassified" }]) {
    const evidence = rate(method);
    assert.ok(evidence.reasons.length === 2 || evidence.reasons.length === 3, method.source);
    assert.equal(new Set(evidence.reasons).size, evidence.reasons.length);
    assert.equal(evidence.explanation, evidence.reasons.join(" "));
  }
  assert.match(rate({ source: "placeholder", price: 1 }).reasons.join(" "), /No sale.*\$1 is a placeholder/);
  assert.match(rate({ source: "estimated-as-is", origin: "price-check" }, {}).reasons.join(" "), /Black Box price check.*as-is.*Model and condition are unspecified.*No matching as-is sale/);
});

test("the meter and reasons describe the evidence behind the recommendation", t => {
  const nodes = new Map();
  const node = () => ({ dataset: {}, style: {}, attributes: {}, setAttribute(key, value) { this.attributes[key] = value; },
    replaceChildren(...entries) { this.children = entries; } });
  const original = global.document;
  global.document = { getElementById(id) { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); }, createElement: node };
  t.after(() => { if (original === undefined) delete global.document; else global.document = original; });
  renderPriceConfidence({ source: "estimated-ai", origin: "photo" }, complete);
  const note = nodes.get("confidence-note");
  const reasons = nodes.get("confidence-reasons");
  assert.equal(note.textContent, "Limited evidence");
  assert.doesNotMatch(note.textContent, /Black Box identification/);
  assert.match(reasons.children[0].textContent, /Black Box identification/);
  assert.equal(reasons.children.length, 3);
  renderPriceConfidence({ source: "placeholder", price: 1 }, {});
  assert.equal(reasons.children.length, 2);
  assert.equal(nodes.get("confidence-meter").attributes["aria-valuenow"], "0");
  assert.equal(note.textContent, "Limited evidence");
  renderPriceConfidence(null, {});
  assert.equal(nodes.get("price-confidence").hidden, true);
});
