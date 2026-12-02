const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const web = path.join(__dirname, "..", "web");
const studio = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(web, "listing-copy.js"), "utf8"), studio);
const sample = JSON.parse(fs.readFileSync(path.join(web, "assets", "sample.json"), "utf8"));

test("a seller name replaces machine identity in copy and pricing facts, while preserving seller edits", () => {
  const recognition = { category: "Headphones", brand: "Sony", model: "WH-1000XM5", color: "Black",
    visibleDetails: "The padded ear cups swivel.", condition: "Light scuffs on ear cups." };
  const item = studio.sellerReviewedItem({ ...recognition, name: "Zoom H1n handheld audio recorder",
    condition: "Tested all buttons.", included: "Foam windscreen", notes: "Comes with a zippered pouch." }, recognition);
  assert.equal(item.name, "Zoom H1n handheld audio recorder");
  assert.equal(item.brand + item.model + item.category + item.color + item.visibleDetails, "");
  const draft = studio.makeDraft(item);
  assert.equal(draft.title, item.name);
  assert.match(draft.description, /Zoom H1n handheld audio recorder for recording interviews/);
  assert.match(draft.description, /Tested all buttons\. Includes a foam windscreen\. Comes with a zippered pouch/);
  assert.doesNotMatch(draft.description, /Sony|1000XM5|ear cups|headphones/i);
});

test("an explicit name in older seller notes is used once and preserves the surrounding details", () => {
  const legacy = { notes: "Has a spare cable.\nItem name: Dr. Martens 1460 boots; The soles have wear.\nSize 9." };
  const item = studio.sellerReviewedItem(legacy);
  assert.equal(item.name, "Dr. Martens 1460 boots");
  const draft = studio.makeDraft(legacy);
  assert.equal(draft.title, item.name);
  assert.equal(draft.description.match(/Dr\. Martens/g).length, 1);
  assert.match(draft.description, /Has a spare cable\. The soles have wear\. Size 9\./);
  assert.doesNotMatch(draft.description, /item name:/i);
  const corrected = studio.makeDraft({ ...legacy, name: "Blue hiking boots" });
  assert.equal(corrected.title, "Blue hiking boots");
  assert.doesNotMatch(corrected.description, /Dr\. Martens/);
  assert.equal(studio.sellerReviewedItem({ notes: "The previous owner's name is scratched on the back." }).name, "");
  assert.equal(studio.sellerReviewedItem({ notes: "This is actually a Helix LT, tested yesterday." }).name, "Helix LT");
  assert.equal(studio.sellerReviewedItem({ name: "Unknown", notes: "The product is called Field Notes." }).name, "Field Notes");
});

test("an exact confirmation keeps recognized features while a changed edition or accessory clears them", () => {
  const recognized = { brand: "Raspberry Pi", model: "Pico 2", category: "Microcontroller development board",
    condition: "Scuff near the port", visibleDetails: "Soldered headers." };
  const confirmed = studio.sellerReviewedItem({ ...recognized, name: "Raspberry Pi Pico 2" }, recognized);
  assert.equal(confirmed.model, recognized.model);
  assert.equal(confirmed.visibleDetails, recognized.visibleDetails);
  const changed = studio.sellerReviewedItem({ ...recognized, name: "Raspberry Pi Pico 2 W" }, recognized);
  assert.equal(changed.model + changed.condition + changed.visibleDetails, "");
  const sleeve = studio.sellerReviewedItem({ ...recognized, name: "Case for Raspberry Pi Pico 2" }, recognized);
  assert.equal(sleeve.model + sleeve.brand + sleeve.category, "");
});

test("the sample describes a use and physical features without claiming working audio", () => {
  const draft = studio.makeDraft({ ...sample.item, ...sample.listingHints });
  assert.match(draft.description, /Black over-ear headphones\. The oval cushions fit around the ears/);
  assert.equal(draft.description.match(/cushions/gi).length, 1);
  assert.equal(draft.description.match(/headband/gi).length, 1);
  assert.doesNotMatch(draft.description, /photo|test|works|noise.cancel|wireless|Bluetooth/i);
});

test("an API or handoff summary adds product-specific use beyond the offline categories", () => {
  const draft = studio.makeDraft({
    category: "Bookbinding cradle",
    productSummary: "The central groove supports folded signatures while you pierce the sewing holes along the spine.",
    visibleDetails: "The wooden base has a central groove, and the logo is stamped underneath.",
    condition: "One corner has a small chip.",
    included: "One awl",
  });
  assert.match(draft.description, /Bookbinding cradle\. The central groove supports folded signatures/);
  assert.equal(draft.description.match(/central groove/gi).length, 1);
  assert.match(draft.description, /corner has a small chip\. Includes one awl\./);
  assert.doesNotMatch(draft.description, /logo|photo|stamp/i);
});

test("old five-field and manual records describe specialist purposes without assuming capabilities", () => {
  const meter = studio.makeDraft({ category: "Optical tachometer", brand: "Extech", color: "Blue", condition: "Untested" });
  assert.match(meter.description, /rotational speed without touching the rotating part/);
  assert.match(meter.description, /Untested/);
  assert.doesNotMatch(meter.description, /accuracy|readout|works|photo/i);
  const recorder = studio.makeDraft({ brand: "Zoom", model: "H1n", category: "Handheld audio recorder" });
  assert.match(recorder.description, /Zoom H1n handheld audio recorder for recording interviews, rehearsals or sounds on location/);
  assert.doesNotMatch(recorder.description, /tested|stereo|microphone|memory card|USB|battery/i);
});

test("legacy recognition clues are omitted while useful features, wear and seller notes survive", () => {
  const item = Object.freeze({
    brand: "Raspberry Pi", model: "Pico 2", category: "Microcontroller development board", color: "Green",
    visibleDetails: "USB connector and edge pads are visible. The body is rectangular. No obvious damage is visible on the photographed side.",
    condition: "Scuff near the port.", included: "Board only", notes: "I tested the USB connection yesterday.",
  });
  const { title, description } = studio.makeDraft(item);
  assert.match(title, /Raspberry Pi Pico 2/i);
  assert.match(description, /programming electronics projects.*reading sensors/i);
  assert.match(description, /a USB connector and edge pads/i);
  assert.match(description, /Scuff near the port\. Board only\. I tested the USB connection yesterday\./);
  assert.doesNotMatch(description, /rectangular|photo|obvious damage|visible|Wi-Fi|soldered/i);
});

test("unconfirmed claims and duplicated features stay out of copy, seller-reported defects remain", () => {
  const { description } = studio.makeDraft({
    category: "Handheld audio recorder",
    productSummary: "A portable way to record interviews using the built-in microphones.",
    visibleDetails: "There are built-in microphones. It works perfectly. The photo shows that the back has a scratch.",
    condition: "Untested", included: "No accessories",
  });
  assert.equal(description.match(/built-in microphones/gi).length, 1);
  assert.match(description, /The back has a scratch\./);
  assert.match(description, /Untested\. No accessories are included/);
  assert.doesNotMatch(description, /works perfectly|photo/);
});

test("early imports can carry photo-based details and a limited condition observation in one field", () => {
  const { description } = studio.makeDraft({
    brand: "Raspberry Pi", model: "Pico 2", category: "Microcontroller development board",
    condition: "USB connector and edge pads are visible. No obvious damage is visible on the photographed side.",
  });
  assert.match(description, /It has a USB connector and edge pads\./);
  assert.match(description, /No obvious damage on the side shown\./);
  assert.doesNotMatch(description, /are visible|is visible|photographed|undamaged|tested/i);
});

test("a case or cable for a recognized device does not inherit the device's intended use", () => {
  const draft = studio.makeDraft({ category: "Headphone case", model: "For Xbox Series S", included: "Case only" });
  assert.doesNotMatch(draft.description, /playing digital Xbox games|listening to music/);
  assert.match(draft.description, /Case only/);
  assert.match(studio.makeDraft({ category: "Stand mixer" }).description, /mixing batters and doughs/);
  assert.doesNotMatch(studio.makeDraft({ category: "Stand for a mixer" }).description, /mixing batters/);
});
