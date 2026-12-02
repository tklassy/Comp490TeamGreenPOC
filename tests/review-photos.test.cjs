const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const web = path.join(__dirname, "..", "web");
const blank = { category: "", brand: "", model: "", color: "", condition: "" };
const reply = (source, item = blank) => ({ ok: true, json: async () => ({ source, item, reviewFlags: [] }) });
const photo = name => ({ name, url: "data:image/jpeg;base64," + Buffer.from(name).toString("base64") });

async function studio() {
  const nodes = new Map(), inquiries = [];
  let elementCount = 0;
  function element(id) {
    if (!nodes.has(id)) nodes.set(id, {
      value: "", textContent: "", children: [], dataset: {}, hooks: {}, hidden: false,
      elements: { namedItem: name => element("field:" + name) }, classList: { add() {}, remove() {}, toggle() {} },
      addEventListener(name, fn) { this.hooks[name] = fn; }, add() {}, focus() {},
      setAttribute(name, value) { this[name] = value; }, removeAttribute(name) { delete this[name]; },
      querySelector: selector => element(id + selector), querySelectorAll: () => [],
      append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; }
    });
    return nodes.get(id);
  }
  const control = element("recheck");
  const document = {
    getElementById: element, querySelector: query => query === "[data-recheck-photos]" ? control : element(query),
    querySelectorAll: () => [], createElement: name => element(name + ++elementCount),
    dispatchEvent() {}, addEventListener() {}
  };
  let answer = async () => reply("live");
  const context = vm.createContext({
    document, crypto: webcrypto, atob, File, Option: function () {}, Event, AbortController, URL, setTimeout, clearTimeout,
    initPricing() {}, updatePriceService() {}, rememberPhotoPrice() {},
    fetch: async (url, options) => {
      if (url === "./api/status") return { ok: true, json: async () => ({ liveEnabled: true }) };
      if (url === "./assets/sample.json") return reply("sample");
      assert.equal(url, "./api/identify");
      inquiries.push(JSON.parse(options.body));
      return answer();
    }
  });
  for (const file of ["photos.js", "app.js"]) vm.runInContext(fs.readFileSync(path.join(web, file), "utf8"), context, { filename: file });
  await new Promise(resolve => setImmediate(resolve));
  element("model-identification").value = "gpt-6.2-astra";
  return { context, element, control, inquiries, setAnswer(fn) { answer = fn; },
    run: js => vm.runInContext(js, context), view: photos => context.replaceListingPhotos(photos) };
}

test("initial manual, sample, live, and restored galleries begin with no additional photos", async () => {
  for (const mode of ["manual", "sample", "live", "saved"]) {
    const h = await studio();
    const pictures = [photo("cover"), photo("side")];
    if (mode === "saved") {
      h.context.restoreListingPhotos(pictures.map(p => ({ photo: p.url, photoName: p.name })));
      h.run("hasReview = true; showView('review');");
    } else {
      h.view(pictures);
      if (mode === "manual") h.context.displayReview("manual", {}, []);
      else await h.context.identify(mode);
    }
    assert.equal(h.control.hidden, true, mode);
    await h.context.identify("live", true);
    assert.equal(h.inquiries.length, mode === "live" ? 1 : 0);
  }
});

test("only retained unsubmitted additions enable the check, even when the gallery is rearranged", async () => {
  const h = await studio();
  const [cover, side, added] = ["cover", "side", "added"].map(photo);
  h.view([cover, side]);
  h.context.displayReview("manual", {}, []);
  h.view([side, cover]);
  assert.equal(h.control.hidden, true);
  h.view([cover]);
  assert.equal(h.control.hidden, true);
  h.context.showView("selection");
  h.view([cover, added]);
  h.context.showView("review");
  assert.equal(h.control.hidden, false);
  h.view([cover, side]);
  assert.equal(h.control.hidden, true);
  h.view([added]);
  assert.deepEqual(Array.from(h.context.additionalPhotoCheck().inputs, p => p.name), ["added"]);
  h.run("service = 'manual'; renderPhotoGalleries();");
  assert.equal(h.control.disabled, true);
  assert.equal(h.element("photo-recheck-note").hidden, false);
  await h.context.identify("live", true);
  assert.equal(h.inquiries.length, 0);
  await h.element("review-check-connection").hooks.click();
  assert.equal(h.control.disabled, false);
  assert.equal(h.inquiries.length, 0);
});

test("failed checks are retryable and successful checks send only the additions and one earlier view", async () => {
  const h = await studio();
  const [cover, side, added, next] = ["cover", "side", "added", "next"].map(photo);
  h.view([cover, side]);
  h.context.displayReview("manual", {}, []);
  h.element("field:brand").value = "Seller correction";
  h.view([cover, side, added]);
  assert.equal(h.inquiries.length, 0);
  h.setAnswer(async () => ({ ok: false, json: async () => ({ error: "Try again." }) }));
  await h.context.identify("live", true);
  assert.equal(h.control.hidden, false);
  assert.equal(h.element("field:brand").value, "Seller correction");
  h.setAnswer(async () => reply("live", { ...blank, brand: "Suggested maker" }));
  await h.context.identify("live", true);
  assert.deepEqual(h.inquiries[1], { images: [cover.url, added.url], modelSelection: "gpt-6.2-astra" });
  assert.equal(h.element("field:brand").value, "Seller correction");
  assert.equal(h.control.hidden, true);
  h.view([added, cover, side]);
  assert.equal(h.control.hidden, true);
  h.view([added, next]);
  assert.deepEqual(Array.from(h.context.additionalPhotoCheck().inputs, p => p.name), ["added", "next"]);
  await h.context.identify("live", true);
  assert.equal(h.inquiries.length, 3);
  assert.deepEqual(h.inquiries[2].images, [added.url, next.url]);
});

test("a cancelled response or a stale listing cannot consume pending photos", async () => {
  const h = await studio();
  const initial = photo("cover"), extra = photo("detail");
  h.view([initial]);
  h.context.displayReview("manual", {}, []);
  h.view([initial, extra]);
  let complete;
  h.setAnswer(() => new Promise(resolve => { complete = resolve; }));
  const task = h.context.identify("live", true);
  await new Promise(resolve => setImmediate(resolve));
  h.element("cancel-photo-check").hooks.click();
  complete(reply("live"));
  await task;
  assert.equal(h.control.hidden, false);
  assert.equal(h.control.disabled, false);
  assert.deepEqual(Array.from(h.context.additionalPhotoCheck().additions, p => p.name), ["detail"]);
});

test("reselecting identical file contents does not offer another paid check", async () => {
  const h = await studio();
  const first = { url: "blob:one", file: new File(["same bytes"], "original.jpg") };
  const again = { url: "blob:two", file: new File(["same bytes"], "renamed.jpg") };
  first.reviewKey = await h.context.filePhotoKey(first);
  again.reviewKey = await h.context.filePhotoKey(again);
  h.view([first]);
  h.context.displayReview("manual", {}, []);
  h.view([again]);
  assert.equal(h.control.hidden, true);
});
