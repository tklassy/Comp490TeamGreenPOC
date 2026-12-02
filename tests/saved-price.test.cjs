const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = fs.readFileSync(path.join(__dirname, "../web/saved-price.js"), "utf8");

function editor(save) {
  const nodes = new Map();
  function byId(id) {
    if (!nodes.has(id)) nodes.set(id, {
      value: "", dataset: {}, classList: { toggle() {} }, listeners: {},
      addEventListener(type, fn) { this.listeners[type] = fn; },
      dispatchEvent(event) { return this.listeners[event.type]?.(event); },
      setAttribute(key, value) { this[key] = value; },
      reportValidity: () => true, querySelectorAll: () => presets,
    });
    return nodes.get(id);
  }
  const presets = [-30, -15, 15].map(percent => {
    const button = byId("preset" + percent);
    button.dataset.savedAdjust = String(percent);
    return button;
  });
  const photos = [{ photoName: "front.jpg", photo: "photo-one" }, { photoName: "back.jpg", photo: "photo-two" }];
  const original = { id: "saved-id", updatedAt: "v1", createdAt: "created", title: "Saved wording",
    description: "Stored description.", price: 19.99, nominal: false, photos, options: { edition: "first" } };
  const state = { id: original.id, updatedAt: original.updatedAt, record: original, savedSources: ["initial"] };
  const calls = [];
  const ctx = vm.createContext({
    byId, publication: state, window: { resellioAccount: { user: { username: "seller" }, refresh() {} }, location: { hash: "#sell" } },
    listingSignature: record => record.title + "/" + record.price,
    formatUSD: value => "$" + value.toFixed(2), Event, saveListing: (id, payload) => {
      calls.push({ id, payload });
      return save ? save(id, payload) : Promise.resolve({ ...original, ...payload.listing, updatedAt: "v2" });
    },
    renderPublicationControls() { ctx.renderSavedPriceEditor(); },
  });
  byId("market-price").value = "19.99";
  byId("market-title").value = "Unsaved wording";
  vm.runInContext(script, ctx);
  ctx.renderSavedPriceEditor();
  return { ctx, byId, state, calls, original };
}

test("USD presets round half-cents up from the saved amount and reject exceeding the maximum", () => {
  const { ctx, byId } = editor();
  assert.equal(ctx.adjustedSavedPrice(10, 15), 12);
  assert.equal(ctx.adjustedSavedPrice(10, -15), 9);
  assert.equal(ctx.adjustedSavedPrice(9_999_999_999, 15), null);
  for (const invalid of ["-1", "1.001", "1e2", "100000000.00", "", null]) {
    assert.equal(ctx.savedPriceCents(invalid), null);
  }
  assert.equal(ctx.savedPriceCents(".07"), 7);
  assert.equal(ctx.savedPriceCents("99999999.99"), 9_999_999_999);
  byId("preset-30").dispatchEvent({ type: "click" });
  assert.equal(byId("market-price").value, "13.99");
  byId("preset15").dispatchEvent({ type: "click" });
  byId("preset15").dispatchEvent({ type: "click" });
  assert.equal(byId("market-price").value, "22.99");
  assert.equal(byId("saved-price-current").textContent, "$19.99");
});

test("price-only save preserves the saved payload, unsaved local wording and account gallery", async () => {
  const { ctx, byId, state, calls, original } = editor();
  byId("market-price").value = "17.45";
  await ctx.saveNewAskingPrice();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].id, original.id);
  assert.equal(calls[0].payload.expectedUpdatedAt, original.updatedAt);
  const { price, nominal, ...rest } = calls[0].payload.listing;
  const { id, createdAt, updatedAt, price: oldPrice, nominal: oldNominal, ...savedRest } = original;
  assert.deepEqual(JSON.parse(JSON.stringify(rest)), savedRest);
  assert.equal(price, 17.45);
  assert.equal(nominal, false);
  assert.equal(byId("market-title").value, "Unsaved wording");
  assert.equal(byId("saved-price-current").textContent, "$17.45");
  assert.deepEqual(state.savedSources, ["initial"]);
  assert.equal(state.updatedAt, "v2");
  await ctx.saveNewAskingPrice();
  assert.equal(calls.length, 1);
});

test("a stale update gives a recovery route and keeps the saved amount unchanged", async () => {
  const { ctx, byId, state, calls } = editor(async () => {
    const error = new Error("Saved listing changed.");
    error.status = 409;
    error.code = "listing_conflict";
    throw error;
  });
  byId("market-price").value = "13.20";
  await ctx.saveNewAskingPrice();
  assert.equal(state.conflict, true);
  assert.equal(state.updatedAt, "v1");
  assert.equal(state.record.price, 19.99);
  assert.equal(byId("saved-price-reopen").hidden, false);
  assert.equal(byId("saved-price-save").disabled, true);
  await ctx.saveNewAskingPrice();
  assert.equal(calls.length, 1);
});
