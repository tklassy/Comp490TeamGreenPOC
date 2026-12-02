const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("a seller correction reaches the exported listing, marketplace facts, price request and saved review", () => {
  const inputs = new Map();
  const element = id => {
    if (!inputs.has(id)) inputs.set(id, {
      value: "", options: [], classList: { toggle() {} }, elements: { namedItem: name => element("field-" + name) },
      addEventListener() {}, add() {}, focus() {}, setAttribute() {}, setCustomValidity() {},
      replaceChildren() {}, reportValidity: () => true, querySelectorAll: () => [],
    });
    return inputs.get(id);
  };
  let requests = 0;
  const context = vm.createContext({
    document: { getElementById: element, querySelector: element, querySelectorAll: () => [], addEventListener() {}, dispatchEvent() {} },
    Event, AbortController, setTimeout() {}, clearTimeout() {}, Option: class {}, notesAffectEstimate: () => true,
    fetch() { requests++; return new Promise(() => {}); },
  });
  const run = script => vm.runInContext(script, context);
  const load = file => run(fs.readFileSync(path.join(__dirname, "..", "web", file), "utf8"));
  load("listing-copy.js");
  load("price-panel.js");
  // The price source and its signature stay real. No service or DOM renderer is needed.
  run("initPricing = () => {}; refreshPricing = () => {}; updatePriceService = () => {};");
  load("photos.js");
  load("app.js");
  load("marketplace.js");
  run("restoreListingPhotos([{photo:'./assets/headphones.webp', photoName:'headphones.webp'}]); displayReview('live', {category:'Headphones',brand:'Sony',model:'WH-1000XM5',color:'Black',condition:''}, [], {visibleDetails:'Padded ear cups.', productSummary:'The cushioned ear cups fit around the ears.',estimatedPriceUsd:125});");
  assert.equal(run("currentPhotoEstimate(readReviewedItem())"), 125);
  element("field-notes").value = "Item name: Zoom H1n handheld audio recorder; Tested all buttons.";
  assert.equal(run("openDraftFromReview()"), true);
  assert.equal(run("priceItem.name"), "Zoom H1n handheld audio recorder");
  assert.equal(run("currentPhotoEstimate(priceItem)"), null);
  const exported = run("exportText()");
  assert.match(exported, /^Zoom H1n handheld audio recorder\n/);
  assert.match(exported, /Tested all buttons/);
  assert.doesNotMatch(exported, /Sony|ear cups|WH-1000XM5|item name:/i);
  const facts = JSON.parse(run("JSON.stringify(Object.fromEntries(reviewedMarketFacts()))"));
  assert.equal(facts["Item name"], "Zoom H1n handheld audio recorder");
  assert.equal(facts["Seller notes"], "Tested all buttons.");
  assert.equal(facts.Model, "Unspecified");
  const before = requests;
  run("const savedItem = readReviewedItem(); restoreReviewFields(savedItem);");
  assert.equal(run("JSON.stringify(readReviewedItem()) === JSON.stringify(savedItem)"), true);
  assert.equal(run("productIntro === null && photoPrice === null && hasReview"), true);
  assert.equal(requests, before);
  run("restoreReviewFields({category:'Headphones',brand:'Sony',model:'WH-1000XM5',visibleDetails:'Padded ear cups.'})");
  element("field-name").value = "Nikon F3 camera";
  element("field-notes").value = "";
  assert.equal(run("readReviewedItem().model + readReviewedItem().visibleDetails"), "");
  assert.equal(run("openDraftFromReview()"), true);
  assert.match(run("exportText()"), /^Nikon F3 camera\n/);
});
