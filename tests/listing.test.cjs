const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const web = path.join(__dirname, "..", "web");
const studio = vm.createContext({ URL });
for (const name of ["listing-copy.js", "sale-link.js", "price-benchmarks.js", "pricing.js"]) {
  vm.runInContext(fs.readFileSync(path.join(web, name), "utf8"), studio, { filename: name });
}
const sample = JSON.parse(fs.readFileSync(path.join(web, "assets", "sample.json"), "utf8"));

const records = ["sales-xbox.json", "sales-headphones.json"].flatMap(file =>
  JSON.parse(fs.readFileSync(path.join(web, "assets", file), "utf8")));
const today = "2026-12-01";
const xbox = { category: "Game console", brand: "Microsoft", model: "Xbox Series S 512GB", color: "White",
  condition: "Good used condition", included: "One standard controller, power cable and HDMI cable" };
const sony = { category: "Over-ear headphones", brand: "Sony", model: "WH-1000XM5",
  condition: "Used", included: "Carrying case" };
const sellerSales = (...prices) => prices.map((price, i) => ({
  price, soldOn: today, url: "https://www.ebay.com/itm/" + (190000000000 + i)
}));

function assertPlaceholder(quote, message) {
  assert.equal(quote?.source, "placeholder", message);
  assert.deepEqual([quote.price, quote.quick, quote.maximum, quote.low, quote.high], [1, 1, 1, 1, 1]);
  assert.equal(quote.currency, "USD");
  assert.match(quote.basis, /editable placeholder/i);
  assert.equal(quote.comparables.length, 0);
  assert.equal(quote.references.length, 0);
}

test("a photo-only hint cannot count as a verified sale for unidentified headphones", () => {
  assert.equal(studio.pricingFor({ ...sample.item, estimatedPriceUsd: 90 }, records, [], today), null);
});

test("a case named after its compatible Sony headphones does not inherit their saved sale prices", () => {
  const name = "Carrying case for Sony WH-1000XM5";
  for (const item of [{ name }, { ...sony, name }, { ...sony, name: "WH-1000XM5 case only" }]) {
    assert.equal(studio.pricingFor(item, records, [], today), null);
    assertPlaceholder(studio.startingPriceFor(item, null, records, today));
  }
  assert.equal(studio.pricingFor({ ...sony, name: "Sony headphones with a carrying case" }, records, [], today).source, "verified");
  assert.equal(studio.startingPriceFor({ name }, 14, records, today, "price-check").price, 14);
});

test("the three strategies interpolate real sold prices for the matched variant and package", () => {
  const result = studio.pricingFor(xbox, records, [], today);
  assert.equal(result.source, "verified");
  assert.equal(result.comparables.length, 6);
  assert.deepEqual([result.quick, result.price, result.maximum, result.low, result.high], [325.75, 350, 360.75, 319, 379]);
  assert.ok(result.comparables.every(row => row.url.startsWith("https://swappa.com/") && row.soldOn && row.kind === "verified"));
  const headphones = studio.pricingFor(sony, records, [], today);
  assert.deepEqual([headphones.quick, headphones.price, headphones.maximum], [111.5, 130, 137.5]);
  const seriesX = studio.pricingFor({ ...xbox, model: "Xbox Series X 1TB disc", color: "Black" }, records, [], today);
  assert.equal(seriesX.price, 541);
});

test("a comparable must match the actual variant, package and used condition", () => {
  for (const changes of [{ model: "Xbox" }, { model: "Series S" }, { color: "Black" }, { condition: "" },
    { category: "Console shell" }, { included: "without a controller" }, { included: "2 controllers" },
    { included: "Xbox Elite controller" }, { notes: "Comes with a game" }, { notes: "Does not power on" },
    { visibleDetails: "Label reads 1 TB" }, { title: "Xbox Series X console" }]) {
    assert.equal(studio.pricingFor({ ...xbox, ...changes }, records, [], today), null, JSON.stringify(changes));
  }
  for (const changes of [{ model: "WF-1000XM5" }, { included: "Case not included" }, { included: "" },
    { visibleDetails: "The right ear cup is cracked." }, { notes: "Label says WF-1000XM5" }]) {
    assert.equal(studio.pricingFor({ ...sony, ...changes }, records, [], today), null);
  }
});

test("seller-attested comparables work outside the catalog and expose observed ranks", () => {
  const result = studio.pricingFor(sample.item, records, sellerSales(80, 100, 120), today);
  assert.equal(result.source, "seller");
  assert.deepEqual([result.quick, result.price, result.maximum, result.low, result.high], [90, 100, 110, 80, 120]);
  assert.equal(studio.pricingFor(sample.item, [], [80, 100, 120], today), null);
});

test("one extreme high or low sale cannot manufacture a third comparable", () => {
  for (const prices of [[80, 100, 9999], [0.01, 100, 110], [50, 50, 500]]) {
    assert.equal(studio.pricingFor(sample.item, [], sellerSales(...prices), today), null);
  }
  const result = studio.pricingFor(sample.item, [], sellerSales(75, 80, 90, 9999), today);
  assert.deepEqual([result.low, result.high, result.comparables.length], [75, 90, 3]);
  for (const clusters of [[50, 55, 300, 310], [100, 105, 190, 197]]) {
    assert.equal(studio.pricingFor(sample.item, [], sellerSales(...clusters), today), null);
  }
});

test("dates, currency, sale status, price and stable listing IDs gate the evidence", () => {
  const first = sellerSales(80, 90);
  const third = sellerSales(80, 90, 100)[2];
  for (const changes of [{ url: "https://www.ebay.co.uk/itm/changed-title/190000000001?ref=alt" },
    { url: "javascript:alert(1)" }, { url: "https://www.ebay.com/sch/test" }, { soldOn: "2026-06-03" },
    { soldOn: "2026-12-02" }, { soldOn: "2026-11-31" }, { soldOn: undefined }, { price: NaN }, { price: 80.001 },
    { bestOfferAccepted: true }, { title: "Best offer accepted" }, { status: "active" }, { currency: "CAD" }]) {
    assert.equal(studio.pricingFor(sample.item, [], [...first, { ...third, ...changes }], today), null, JSON.stringify(changes));
  }
  assert.ok(studio.pricingFor(sample.item, [], [...first, { ...third, soldOn: "2026-06-04" }], today));
  const auction = sellerSales(80, 90, 100).map((row, i) => ({ ...row, url: "http://auctions.shopgoodwill.com/lot?id=" + (100 + i) }));
  assert.equal(studio.pricingFor(sample.item, [], auction, today).price, 90);
  const duplicate = { ...auction[0], url: auction[0].url + "&ref=test" };
  assert.equal(studio.pricingFor(sample.item, [], [auction[0], auction[1], duplicate], today), null);
});

test("searched sales require dated sources and share listing IDs across all methods", () => {
  const searched = sellerSales(80, 90, 100).map(row => ({ ...row, title: "Reviewed item", source: "eBay", soldOn: today }));
  assert.equal(studio.pricingFor(sample.item, [], [], today, searched).source, "searched");
  assert.equal(studio.pricingFor(sample.item, [], sellerSales(80), today, searched.slice(0, 2)), null);
  assert.equal(studio.pricingFor(sample.item, [], sellerSales(80, 90), today, searched.slice(2)).source, "mixed");
  assert.equal(studio.pricingFor(sample.item, [], [], today, searched.map(row => ({ ...row, soldOn: undefined }))), null);
  const result = studio.pricingFor(sony, records, [{ price: 999, soldOn: today, url: "https://swappa.com/listing/view/LAMK34170?test=1" }], today);
  assert.equal(result.comparables.length, 3);
  assert.equal(result.price, 130);
});

test("seller-confirmed catalog URLs can fill missing details but cannot override conflicting product evidence", () => {
  const headphoneSales = records.filter(sale => sale.productId === "sony-wh-1000xm5");
  assert.equal(studio.pricingFor({ category: "Headphones" }, records, headphoneSales, today).source, "seller");
  assert.equal(studio.pricingFor({ ...sony, model: "WH-1000XM4", included: "" }, records, headphoneSales, today), null);
  assert.equal(studio.pricingFor({ ...sony, included: "Headphones only" }, records, headphoneSales, today), null);
  assert.equal(studio.pricingFor({ ...sony, condition: "For parts" }, records, headphoneSales, today), null);
  assert.equal(studio.pricingFor({ category: "Headphones" }, records, headphoneSales.map(s => ({ ...s, price: 5 })), today), null);
});

test("pickup instructions preserve comparable identity, while new defects trigger review", () => {
  assert.equal(studio.notesAffectEstimate("Local pickup."), false);
  assert.equal(studio.notesAffectEstimate("Local pickup. Left side does not work."), true);
});

test("listing copy includes confirmed features, accessories and testing notes", () => {
  const item = { ...sample.item, ...sample.listingHints, included: "carrying case", notes: "Left side does not work." };
  const draft = studio.makeDraft(item);
  assert.match(draft.title, /headphones/i);
  assert.match(draft.description, /oval cushions/);
  assert.match(draft.description, /carrying case/);
  assert.match(draft.description, /left side does not work/i);
  const sparse = studio.makeDraft(sample.item);
  assert.doesNotMatch(sparse.description, /works|tested|includes|new condition/i);
});

test("automatic starting prices derive from the right disclosed source without claiming exact sales", () => {
  const priced = studio.startingPriceFor(sample.item, null, records, today);
  assert.equal(priced.source, "estimated-category");
  assert.deepEqual([priced.quick, priced.price, priced.maximum], [9.62, 13.75, 17.87]);
  assert.match(priced.basis, /50% of the reference new price/);
  assert.ok(priced.references.every(ref => ref.observedOn === today && ref.url.startsWith("https://")));
  assert.equal(priced.comparables.length, 0);
  for (const [category, amount] of [["Cup", 0.87], ["Game controller", 8.75], ["Power drill", 20],
    ["Computer keyboard", 6.50], ["Computer mouse", 5]]) {
    assert.equal(studio.startingPriceFor({ category }, null, [], today).price, amount, category);
  }
  assertPlaceholder(studio.startingPriceFor(sample.item, null, [], "2030-01-01"));
});

test("known models get a conditional model estimate with compatible package and condition assumptions", () => {
  const unconfirmed = { ...xbox, included: "", condition: "" };
  assert.equal(studio.pricingFor(unconfirmed, records, [], today), null);
  const estimate = studio.startingPriceFor(unconfirmed, 790000, records, today);
  assert.equal(estimate.source, "estimated-model");
  assert.equal(estimate.price, 350);
  assert.ok(estimate.references.every(ref => /Series S 512GB/i.test(ref.title)));
  assert.equal(estimate.comparables.length, 0);
  assert.match(estimate.basis, /good condition with one standard controller/);
  const phones = studio.startingPriceFor({ ...sony, included: "", condition: "" }, null, records, today);
  assert.equal(phones.price, 130);
  assert.match(phones.basis, /carrying case/);
  for (const changes of [{ included: "console only" }, { included: "2 controllers" }, { notes: "Does not power on" },
    { category: "Controller" }, { color: "Black" }, { notes: "Label reads 1 TB" }]) {
    assertPlaceholder(studio.startingPriceFor({ ...unconfirmed, ...changes }, 250, records, today), JSON.stringify(changes));
  }
});

test("the legacy bare Raspberry Pi Pico 2 handoff gets a SKU-specific offline estimate", () => {
  const pico = { category: "Microcontroller development board", brand: "Raspberry Pi", model: "Pico 2", color: "Green",
    visibleDetails: "USB connector and edge pads are visible. No obvious damage is visible on the photographed side." };
  const quote = studio.startingPriceFor(pico, null, records, today);
  assert.equal(quote.source, "estimated-model");
  assert.equal(quote.benchmarkType, "new-retail-anchor");
  assert.deepEqual([quote.quick, quote.price, quote.maximum], [1.75, 2.50, 3.25]);
  assert.match(quote.basis, /Raspberry Pi Pico 2/i);
  assert.ok(quote.references.every(ref => ref.price === 5 && ref.url.startsWith("https://")));
  assert.equal(quote.comparables.length, 0);
  assert.equal(studio.startingPriceFor({ ...pico, notes: "No soldered headers" }, null, records, today).price, 2.50);
  for (const extra of [{ model: "Pico 2 W" }, { model: "Pico 2H" }, { model: "Pico 2 WH" }, { model: "Pico" },
    { brand: "Other" }, { included: "Board and header kit" }, { visibleDetails: "Pin headers installed" },
    { notes: "Cracked USB connector" }, { condition: "Untested" }]) {
    assertPlaceholder(studio.startingPriceFor({ ...pico, ...extra }, null, records, today), JSON.stringify(extra));
  }
});

test("bounded hints work for identifiable everyday items, including those outside known classes", () => {
  const recorder = { brand: "Zoom", model: "H1n", category: "Digital audio recorder" };
  const estimate = studio.startingPriceFor(recorder, 60, records, today);
  assert.equal(estimate.source, "estimated-ai");
  assert.deepEqual([estimate.quick, estimate.price, estimate.maximum], [48, 60, 72]);
  assert.equal(estimate.comparables.length, 0);
  const tachometer = { category: "Optical tachometer", brand: "Benchcraft", model: "TS-04", condition: "Good used condition" };
  const unusual = studio.startingPriceFor(tachometer, 60, records, today);
  assert.deepEqual([unusual.quick, unusual.price, unusual.maximum], [48, 60, 72]);
  assert.match(unusual.basis, /initial estimate/i);
  assert.equal(studio.startingPriceFor({ category: "Game console" }, 120, records, today).price, 120);
  assertPlaceholder(studio.startingPriceFor({ category: "Game console" }, null, records, today));
  for (const [item, hint] of [[recorder, 790000], [{ category: "Item" }, 15], [{ category: "Antique painting" }, 90],
    [{ category: "Phone case", model: "ABC" }, 60], [{ category: "Headphones", model: "Ear pads for WH1000XM5" }, 100],
    [{ ...recorder, notes: "Untested" }, 60], [{ ...recorder, condition: "Broken" }, 60], [{ ...recorder, notes: "Bundle" }, 60],
    [{ category: "Cordless drill", included: "Battery and charger" }, null]]) {
    assertPlaceholder(studio.startingPriceFor(item, hint, records, today), JSON.stringify(item));
  }
});

test("every nonempty draft receives an editable price even when offline and unvalued", () => {
  for (const details of [{ color: "Green" }, { condition: "Broken" }, { category: "Unidentified object" },
    { visibleDetails: "One translucent edge." }, { notes: "Local pickup." }, { included: "One cable" },
    { brand: "Unknown maker" }, { model: "MX-3" }, { category: "物品" }]) {
    assertPlaceholder(studio.startingPriceFor(details, null, [], today), JSON.stringify(details));
  }
  for (const empty of [null, {}, { color: "   " }, { estimateUsd: 25 }, { source: "sample" }]) {
    assert.equal(studio.startingPriceFor(empty, 60, records, today), null);
  }
});

test("only a trusted condition-specific check can price an identified broken or untested item", () => {
  const defective = { ...sony, notes: "Left ear cup is silent." };
  assert.equal(studio.pricingFor(defective, records, [], today), null);
  for (const flag of [undefined, false, "true", 1]) {
    assertPlaceholder(studio.startingPriceFor(defective, 26, records, today, flag));
  }
  for (const details of [defective, { ...sony, condition: "Untested" }, { ...defective, brand: "" }, { ...defective, model: "" }]) {
    const quote = studio.startingPriceFor(details, 26, records, today, true);
    assert.equal(quote.source, "estimated-as-is");
    assert.deepEqual([quote.quick, quote.price, quote.maximum], [26, 26, 26]);
    assert.match(quote.basis, /as-is/);
    assert.equal(quote.comparables.length, 0);
    assert.equal(quote.references.length, 0);
  }
  for (const [details, amount] of [[defective, 790000], [defective, 26.999], [defective, null],
    [{ ...defective, category: "Game console" }, 26]]) {
    assertPlaceholder(studio.startingPriceFor(details, amount, records, today, true));
  }
});

test("current estimates price unusual, premium, incomplete and as-is items using explicit provenance", () => {
  for (const [item, amount] of [
    [{ category: "Digital audio recorder", brand: "Zoom", model: "H1n" }, 60],
    [{ category: "Optical tachometer" }, 60],
    [{ category: "Vintage concert poster", model: "Original signed 1972 tour poster" }, 1200],
    [{ category: "Pro cinema camera", brand: "Canon", model: "C300 Mark III" }, 4200],
    [{ category: "Game console", model: "Xbox Series S 512GB", included: "Console only, without a controller" }, 185],
    [{ category: "Phone case", model: "OtterBox Defender for iPhone 15" }, 12],
    [{ category: "Electronics", visibleDetails: "The front panel reads Xbox Series S." }, 220],
    [{ category: "Unknown", visibleDetails: "A TV on a tabletop." }, 75],
    [{ category: "Other", visibleDetails: "A multimeter is visible." }, 24],
    [{ category: "Coffee mug" }, 1]
  ]) {
    const researched = studio.startingPriceFor(item, amount, records, today, "price-check");
    assert.equal(researched.source, "estimated-researched", JSON.stringify(item));
    assert.equal(researched.price, amount);
    assert.equal(researched.origin, "price-check");
    assert.equal(researched.comparables.length, 0);
    const photo = studio.startingPriceFor(item, amount, records, today, "photo");
    assert.equal(photo.source, "estimated-ai");
    assert.equal(photo.origin, "photo");
    assert.equal(photo.price, amount);
  }
  for (const item of [{ category: "Unbranded camcorder", condition: "Untested" },
    { category: "Game console", visibleDetails: "Cracked housing" },
    { category: "Optical tachometer", included: "Missing battery cover" }]) {
    const price = studio.startingPriceFor(item, 35, records, today, "photo");
    assert.deepEqual([price.source, price.origin, price.quick, price.price, price.maximum], ["estimated-as-is", "photo", 35, 35, 35]);
  }
  assert.equal(studio.startingPriceFor(sony, 1, records, today, true).price, 130);
  assert.equal(studio.startingPriceFor({ ...sony, condition: "Broken" }, 1, records, today, true).source, "estimated-as-is");
  for (const [item, amount] of [[{ color: "Black" }, 250], [{ category: "Unidentified object" }, 20],
    [{ category: "Electronics", visibleDetails: "A smooth silver rectangle." }, 65],
    [{ category: "Laser scanner" }, 790000], [{ category: "Headphones", model: "Replacement ear pads" }, 99]]) {
    assertPlaceholder(studio.startingPriceFor(item, amount, records, today, "price-check"), JSON.stringify(item));
  }
});

test("offline family estimates disclose the matched product assumptions and preserve real reference links", () => {
  for (const [item, amount, type] of [
    [{ category: "Game controller", brand: "Microsoft", model: "Xbox wireless controller 1914" }, 23.01, "new-retail-anchor"],
    [{ category: "Game controller", brand: "Sony", model: "PS5 DualSense" }, 27.50, "new-retail-anchor"],
    [{ category: "Wireless controller" }, 13.75, "new-retail-anchor"],
    [{ category: "Game console", model: "Nintendo Switch Lite" }, 100, "used-sales"],
    [{ category: "Daypack" }, 10, "new-retail-anchor"], [{ category: "Basketball" }, 8, "new-retail-anchor"],
    [{ category: "Toaster" }, 6.17, "new-retail-anchor"],
    [{ category: "Electronics", visibleDetails: "Xbox Series S" }, 350, "model-family-sales"]
  ]) {
    const quote = studio.startingPriceFor(item, null, records, today);
    assert.equal(quote.price, amount, JSON.stringify(item));
    assert.equal(quote.benchmarkType, type);
    assert.ok(quote.references.length && quote.references.every(sale => sale.url.startsWith("https://")));
    assert.equal(quote.comparables.length, 0);
  }
  for (const item of [{ category: "Game controller", model: "Xbox Elite Series 2" },
    { category: "Game controller", model: "PowerA wired for Xbox Series X" },
    { category: "Game controller", model: "DualSense Edge" },
    { category: "Game console", model: "Nintendo Switch Lite", notes: "No charger" },
    { category: "Backpack", notes: "Technical hiking pack" }, { category: "Basketball", notes: "Autographed" }]) {
    assertPlaceholder(studio.startingPriceFor(item, null, records, today), JSON.stringify(item));
  }
});

test("specific high-value items keep a researched estimate when typical budget products cannot justify a ceiling", () => {
  for (const [category, amount] of [["Concert grand piano", 45000], ["Thermal imaging camera", 7300], ["Ultra-wide laboratory spectrometer", 9500]]) {
    const quote = studio.startingPriceFor({ category }, amount, [], today, "price-check");
    assert.equal(quote.source, "estimated-researched");
    assert.equal(quote.price, amount);
  }
  assert.notEqual(studio.startingPriceFor({ category: "Coffee mug" }, 9500, [], today, "price-check").price, 9500);
  assertPlaceholder(studio.startingPriceFor({ category: "Electronics", color: "Silver" }, 7300, [], today, "price-check"));
});

test("model-only, maker/number and focal detail identities agree with current price checks", () => {
  for (const [item, amount] of [[{ model: "PS5" }, 390], [{ brand: "Nokia", model: "3310" }, 30],
    [{ visibleDetails: "A stand mixer sits on the counter." }, 110], [{ visibleDetails: "A ceramic vase." }, 11]]) {
    const quote = studio.startingPriceFor(item, amount, records, today, "price-check");
    assert.deepEqual([quote.source, quote.price], ["estimated-researched", amount]);
  }
  for (const item of [{ visibleDetails: "A gray shape next to an Xbox Series S." },
    { category: "Electronic device", visibleDetails: "Compatible with Xbox Series S." },
    { category: "Unknown", visibleDetails: "The item is beside a stand mixer." },
    { category: "Electronics", visibleDetails: "A rectangular frame surrounds a shiny surface." },
    { title: "Unknown item beside a Nintendo Switch Lite" }, { category: "Flat rectangular shape" },
    { category: "Item", brand: "Nokia", model: "128GB" }]) {
    assertPlaceholder(studio.startingPriceFor(item, 110, records, today, "price-check"), JSON.stringify(item));
    assertPlaceholder(studio.startingPriceFor(item, null, records, today), JSON.stringify(item));
  }
});

test("one or two validated sales produce a limited range and can corroborate a current estimate", () => {
  const item = { category: "Optical tachometer" };
  const search = (...prices) => sellerSales(...prices).map(row => ({ ...row, title: "Reviewed optical tachometer", source: "eBay" }));
  const quote = (prices, hint = null) => studio.startingPriceFor(item, hint, [], today, "price-check", prices);
  const one = quote(search(80));
  assert.deepEqual([one.source, one.quick, one.price, one.maximum, one.supportingSales.length], ["estimated-limited-sales", 68, 80, 92, 1]);
  assert.equal(one.comparables.length, 0);
  const two = quote(search(80, 100));
  assert.deepEqual([two.source, two.quick, two.price, two.maximum], ["estimated-limited-sales", 80, 90, 100]);
  assert.equal(two.origin, undefined);
  const blend = quote(search(80), 100);
  assert.deepEqual([blend.price, blend.origin, blend.references.length], [90, "price-check", 1]);
  assert.match(blend.basis, /median/);
  assert.deepEqual(Array.from(quote(search(80, 100), 95).supportingSales, r => r.price), [80, 100]);
  assert.equal(quote(search(80, 100), 95).price, 95);
  assertPlaceholder(quote(search(20, 300)));
  assert.equal(quote(search(20, 300), 280).price, 290);
  assert.equal(quote(search(80, 1000), 200).source, "estimated-researched");
  assert.equal(quote(search(1), 90).price, 90);
  assert.equal(quote(search(1)).source, "estimated-limited-sales");
  assertPlaceholder(studio.startingPriceFor({ category: "TV" }, 1, [], today, "price-check"));
  const dollarTV = search(1).map(row => ({ ...row, title: "Used television, collected locally" }));
  assert.equal(studio.startingPriceFor({ category: "TV" }, 1, [], today, "price-check", dollarTV).source, "estimated-limited-sales");
  const mixers = search(80, 90, 100).map(row => ({ ...row, title: "Used stand mixer" }));
  assert.equal(studio.pricingFor({ visibleDetails: "A stand mixer." }, [], [], today, mixers).price, 90);
  const first = search(80)[0];
  assert.equal(quote([first, { ...first, url: first.url + "?ref=abc" }]).supportingSales.length, 1);
  for (const overrides of [{ soldOn: "2025-01-01" }, { bestOfferAccepted: true }, { price: null }, { title: "Best offer accepted" }]) {
    assertPlaceholder(quote([{ ...first, ...overrides }]));
  }
  const known = records.find(row => row.productId === "sony-wh-1000xm5");
  const conflicting = studio.startingPriceFor({ ...sony, category: "Console", condition: "Broken" }, null, records, today, false, [known]);
  assertPlaceholder(conflicting);
});
