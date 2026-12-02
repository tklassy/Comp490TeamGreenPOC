const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = fs.readFileSync(path.join(__dirname, "../web/price-panel.js"), "utf8");

function pricePanel() {
  const nodes = new Map();
  function byId(id) {
    if (!nodes.has(id)) nodes.set(id, {
      value: "", dataset: {}, textContent: "", handlers: {},
      addEventListener(type, fn) { this.handlers[type] = fn; },
      emit(type) { this.handlers[type]({ currentTarget: this }); },
      setAttribute(key, value) { this[key] = value; },
      querySelector() { return byId(id + "-amount"); },
    });
    return nodes.get(id);
  }
  const options = ["quick", "price", "maximum"].map(key => {
    const button = byId(key);
    button.dataset.price = key;
    return button;
  });
  const ctx = vm.createContext({
    byId, document: { querySelectorAll: () => options, dispatchEvent() {} },
    currentView: "draft", formatUSD: amount => "$" + amount.toFixed(2),
    Event, AbortSignal, fetch: () => new Promise(() => {}), renderPriceConfidence() {},
    reviewedFields: ["name"], notesAffectEstimate: () => false,
  });
  const run = text => vm.runInContext(text, ctx);
  run(script);
  run("initPricing()");
  function quote(price, source = "estimated-researched") {
    ctx.quote = { source, quick: price * .8, price, maximum: price * 1.2 };
    run("priceRange = quote; reflectStrategy()");
  }
  const input = byId("listing-price"), slider = byId("asking-price-slider");
  function type(value) { input.value = value; input.emit("input"); }
  function move(value) { slider.value = value; slider.emit("input"); }
  return { byId, run, input, slider, quote, type, move };
}

test("the thumb follows the selected offer but the recommendation determines the ceiling", () => {
  const { byId, input, slider, quote } = pricePanel();
  quote(25.25);
  assert.equal(input.value, "25.25");
  assert.equal(slider.value, "25");
  assert.equal(slider.max, "51");
  assert.equal(slider["aria-valuetext"], "$25.00");
  byId("maximum").emit("click");
  assert.equal(input.value, "30.30");
  assert.equal(slider.value, "30");
  assert.equal(slider.max, "51");
  byId("quick").emit("click");
  assert.equal(input.value, "20.20");
  assert.equal(slider.value, "20");
  assert.equal(slider["aria-valuetext"], "$20.00");
  assert.equal(slider.max, "51");
});

test("only an unknown recommended dollar uses the thousand-dollar fallback", () => {
  const { slider, quote, type } = pricePanel();
  quote(1, "placeholder");
  assert.equal(slider.max, "1000");
  assert.equal(slider.value, "1");
  quote(1, "verified");
  assert.equal(slider.max, "2");
  type("0");
  assert.equal(slider.value, "0");
  assert.equal(slider["aria-valuetext"], "$0.00");
});

test("manual extensions stay available for lower prices and grow when a higher price is typed", () => {
  const { byId, slider, quote, type, move, input, run } = pricePanel();
  quote(10);
  type("100.37");
  assert.equal(input.value, "100.37");
  assert.equal(slider.value, "100");
  assert.equal(slider.max, "101");
  move("10");
  assert.equal(input.value, "10.00");
  assert.equal(slider.max, "101");
  type("52.05");
  assert.equal(slider.max, "101");
  type("121.89");
  assert.equal(slider.max, "122");
  assert.equal(slider.value, "122");
  assert.equal(slider["aria-valuetext"], "$122.00");
  assert.equal(input.value, "121.89");
  byId("price").emit("click");
  assert.equal(slider.max, "20");
  run("resetPricing()");
  assert.equal(slider.max, "1000");
  assert.equal(Number(slider.value), 0);
  quote(3.14);
  assert.equal(slider.max, "7");
});

test("a delayed estimate and restored price preserve the seller's custom amount", () => {
  const { slider, quote, move, input, run, byId } = pricePanel();
  run("reflectStrategy()");
  assert.equal(input.value, "");
  assert.equal(slider.max, "1000");
  move("0");
  quote(90);
  assert.equal(input.value, "0.00");
  assert.equal(slider.max, "180");
  run("showPriceStatus({controller:{}},true,true)");
  assert.match(byId("lookup-status-text").textContent, /initial estimate is \$90\.00/);
  run("refreshPricing = () => { priceRange = quote; reflectStrategy() }; restorePostedPrice({ name: 'Saved item' }, 294.76)");
  assert.equal(input.value, "294.76");
  assert.equal(slider.max, "295");
  assert.equal(slider.value, "295");
  assert.equal(slider["aria-valuetext"], "$295.00");
  move("176");
  assert.equal(slider.max, "295");
  quote(250);
  assert.equal(input.value, "176.00");
  assert.equal(slider.max, "500");
});

test("a manual cent amount survives later estimates, including the largest valid asking price", () => {
  const { slider, input, type, quote } = pricePanel();
  type("7.50");
  quote(19.75);
  assert.equal(input.value, "7.50");
  assert.equal(slider.value, "8");
  assert.equal(slider.max, "40");
  type("99999999.99");
  assert.equal(input.value, "99999999.99");
  assert.equal(slider.value, "99999999");
  assert.equal(slider.max, "99999999");
});
