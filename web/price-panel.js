"use strict";

let savedSales = [];
let salesReady = false;
let priceItem = null;
let itemKey = "";
let photoPrice = null;
let strategy = "price";
let postedWasNominal = false;
let savedPriceKey = "";
let priceRange = null;
let expandedAskingLimit = 0;
const searches = new Map();
const strategyLabels = { quick: "Quick sale", price: "Resellio recommended price", maximum: "Maximum profit" };

function priceSignature(item) {
  return JSON.stringify(reviewedFields.map(key => {
    if (key === "notes" && !notesAffectEstimate(item.notes)) return "";
    return (item[key] || "").trim().toLowerCase().replace(/\s+/g, " ");
  }));
}

function rememberPhotoPrice(item, amount, fromLiveRecognition) {
  photoPrice = Number.isFinite(amount) && amount > 0 ? { item, amount, fromLiveRecognition } : null;
}

function currentPhotoEstimate(item) {
  if (!photoPrice) return null;
  // Confirming ordinary wear, an item-only sale, or pickup does not change the identity in the photo.
  const comparable = { ...item };
  if (!photoPrice.item.condition && /^(?:(?:good|very good|excellent|working|used)\s*)+(?:condition)?[.!]?$/i.test(item.condition)) comparable.condition = "";
  if (/^(?:none|no (?:extras|accessories)|item only)[.!]?$/i.test(item.included)) comparable.included = "";
  return priceSignature(comparable) === priceSignature(photoPrice.item) ? photoPrice.amount : null;
}

function resetPricing() {
  for (const search of searches.values()) search.controller?.abort();
  searches.clear();
  priceItem = null;
  itemKey = "";
  photoPrice = null;
  priceRange = null;
  strategy = "price";
  postedWasNominal = false;
  savedPriceKey = "";
  expandedAskingLimit = 0;
  syncAskingSlider("");
  byId("price-comparisons").open = false;
  setPriceStatus("", "");
  renderPriceConfidence(null);
}

function priceReviewedItem(item) {
  const nextKey = priceSignature(item);
  if (nextKey !== itemKey) expandedAskingLimit = 0;
  if (strategy === "posted" && itemKey !== nextKey) strategy = "price";
  if (strategy === "custom" && priceItem && item.name && identityWords(item.name) !== identityWords(priceItem.name)
    && !sellerNameMatchesRecognition(item.name, priceItem)) strategy = "price";
  priceItem = item;
  itemKey = nextKey;
  refreshPricing();
}

function restorePostedPrice(item, amount, nominal = false) {
  if (!item || amount == null || String(amount).trim() === "") return false;
  const value = Number(amount);
  if (!Number.isFinite(value) || value < 0 || value > 99999999.99) return false;
  resetPricing();
  priceItem = item;
  itemKey = savedPriceKey = priceSignature(item);
  strategy = "posted";
  postedWasNominal = nominal === true && value === 1;
  byId("listing-price").value = value.toFixed(2);
  byId("market-price").value = value.toFixed(2);
  refreshPricing();
  return true;
}

function priceCheckPending() {
  return Object.hasOwn(strategyLabels, strategy) && byId("lookup-status").dataset.state === "checking";
}

function syncAskingSlider(raw) {
  const slider = byId("asking-price-slider");
  const recommended = priceRange?.price;
  const base = priceRange?.source !== "placeholder" && Number.isFinite(recommended) && recommended > 0
    ? Math.ceil(recommended * 2) : 1000;
  const value = Number(raw);
  const valid = raw !== "" && Number.isFinite(value) && value >= 0 && value <= 99_999_999.99 &&
    Number(value.toFixed(2)) === value;
  // A lower price entered by typing or dragging still leaves the enlarged track usable.
  if (valid && (strategy === "custom" || strategy === "posted") && value > base) {
    expandedAskingLimit = Math.max(expandedAskingLimit, value);
  }
  // The number field can retain cents above the last selectable whole dollar.
  const upper = Math.min(99_999_999, Math.ceil(Math.max(base, expandedAskingLimit, valid ? value : 0)));
  const thumb = valid ? Math.min(upper, Math.round(value)) : 0;
  slider.max = String(upper);
  slider.value = String(thumb);
  slider.setAttribute("aria-valuetext", formatUSD(thumb));
  byId("asking-price-upper").textContent = formatUSD(upper);
}

function reflectStrategy() {
  const input = byId("listing-price");
  const automatic = Object.hasOwn(strategyLabels, strategy);
  for (const button of document.querySelectorAll("[data-price]")) {
    const key = button.dataset.price;
    button.disabled = !priceRange;
    button.setAttribute("aria-pressed", String(Boolean(priceRange) && strategy === key));
    button.querySelector("strong").textContent = priceRange ? formatUSD(priceRange[key]) : "—";
  }
  if (automatic) {
    input.value = priceRange ? priceRange[strategy].toFixed(2) : "";
    if (currentView === "marketplace") byId("market-price").value = input.value;
  }
  let choice = "";
  if (priceRange?.source === "placeholder" && automatic) choice = "Editable placeholder. Market value is unknown.";
  else if (priceRange && automatic) choice = strategyLabels[strategy] + " selected. You can edit this amount.";
  else if (strategy === "posted") choice = "Asking price used in the simulated listing.";
  else if (strategy === "custom" && input.value) choice = "Custom asking price.";
  byId("price-choice").textContent = choice;
  syncAskingSlider(input.value);
  renderPriceConfidence(priceRange, priceItem);
  document.dispatchEvent(new Event("resellio-price-updated"));
}

function isNominalAskingPrice() {
  if (strategy === "posted") return postedWasNominal;
  return strategy !== "custom" && priceRange?.source === "placeholder";
}

function renderEvidence() {
  const details = byId("price-comparisons");
  const rows = byId("price-rows");
  rows.replaceChildren();
  const sales = priceRange?.comparables || [];
  const sources = sales.length ? sales : priceRange?.references || [];
  details.hidden = sources.length === 0;
  if (!priceRange) {
    const pending = byId("lookup-status").dataset.state === "checking";
    byId("price-basis").textContent = pending ? "" :
      "Add the item name or model in Item details to get an estimate, or enter your own price.";
    return;
  }
  if (sales.length) {
    byId("price-basis").textContent = "Based on " + sales.length + " comparable sales, ranging from " +
      formatUSD(priceRange.low) + " to " + formatUSD(priceRange.high) + " including shipping, before tax.";
    if (sales.some(sale => sale.kind === "searched") && (!priceItem.condition || !priceItem.included)) {
      byId("price-basis").textContent += " Where details are missing, the estimate assumes ordinary used condition or the item alone.";
    }
    byId("price-match").textContent = "The Resellio recommended price is the median sale price. Quick sale uses the lower quartile and Maximum profit uses the upper quartile.";
  } else {
    const explanations = {
      "estimated-category": priceRange.benchmarkType === "model-family-sales"
        ? "The estimate uses sales of a related model. Confirm the exact edition for a closer comparison."
        : "This estimate uses reference prices for similar items.",
      "estimated-model": priceRange.benchmarkType === "new-retail-anchor"
        ? "This estimate uses the model’s new retail price and assumes ordinary used condition."
        : "This estimate uses sales of the same model. Condition and included items can affect the price.",
      "estimated-ai": "Estimated from the photo and item details.",
      "estimated-researched": "The Resellio recommended price uses the Black Box estimate. Quick sale and Maximum profit adjust it by up to 20%.",
      "estimated-limited-sales": "This estimate uses a small number of comparable sales. See pricing evidence for the amounts.",
      "estimated-as-is": "All three choices use the same as-is estimate for the reported condition."
    };
    byId("price-basis").textContent = explanations[priceRange.source] || priceRange.basis;
    byId("price-match").textContent = priceRange.basis;
  }
  for (const source of sources) {
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.href = source.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = source.title || source.label || source.source;
    if (Number.isFinite(source.price)) {
      const amount = document.createElement("strong");
      amount.textContent = formatUSD(source.price);
      li.append(amount);
    }
    const meta = document.createElement("small");
    meta.textContent = [source.source, source.soldOn || source.observedOn].filter(Boolean).join(" · ");
    li.append(link, meta);
    rows.append(li);
  }
}

function setPriceStatus(state, message) {
  const status = byId("lookup-status");
  const text = byId("lookup-status-text");
  status.hidden = !message;
  status.dataset.state = state;
  // Revisited steps and unrelated updates should not repeat the same announcement.
  if (text.textContent !== message) text.textContent = message;
}

function showPriceStatus(search, canSearch, pending) {
  const supported = priceRange && priceRange.source !== "placeholder";
  const amount = supported ? formatUSD(priceRange.price) : "";
  const matches = priceRange?.comparables?.length || priceRange?.supportingSales?.length || 0;
  if (pending) {
    const activity = search?.controller ? "Black Box price check in progress. Checking completed sales for this item."
      : !salesReady ? "Checking saved sale prices." : "Checking availability for live pricing.";
    const interim = amount ? "The initial estimate is " + amount + "."
      : "A recommended price is pending.";
    setPriceStatus("checking", activity + " " + interim);
  } else if (search?.failed) {
    setPriceStatus("error", "Live price check failed. " + search.failed);
  } else if (search || matches) {
    const outcome = matches ? "Based on " + matches + (search ? " matching completed " : " saved matching ")
      + (matches === 1 ? "sale." : "sales.")
      : search?.comparables?.length ? "The returned sales did not establish a comparable price range."
      : "No matching completed sales were verified.";
    const result = amount ? "The Resellio recommended price is " + amount + "." : "Market value is unknown.";
    const completed = search ? "Black Box price check complete." : "Saved price check complete.";
    setPriceStatus("complete", completed + " " + outcome + " " + result);
  } else if (canSearch && (service === "manual" || service === "static")) {
    const message = service === "manual" ? "Live price search is off." : "Live price search is unavailable offline.";
    setPriceStatus("offline", message + (amount ? " The estimate uses information already available." : " You can enter an asking price."));
  } else {
    setPriceStatus("", "");
  }
}

function refreshPricing() {
  if (!priceItem) return;
  const search = searches.get(itemKey);
  const now = new Date();
  const sales = search?.comparables || [];
  const verified = pricingFor(priceItem, savedSales, [], now, sales);
  const hint = currentPhotoEstimate(priceItem);
  const webAmount = search?.estimateUsd;
  // The live photo prompt and price search explicitly price disclosed defects as-is.
  // Preserve the condition reported in each request when qualifying its estimate.
  const photoSource = hint && photoPrice?.fromLiveRecognition ? "photo" : false;
  priceRange = verified || startingPriceFor(priceItem, webAmount ?? hint, savedSales, now, webAmount ? "price-check" : photoSource, sales);
  if (priceRange?.source === "placeholder" && webAmount && hint) {
    priceRange = startingPriceFor(priceItem, hint, savedSales, now, photoSource, sales);
  }
  const canSearch = Boolean(itemKey !== savedPriceKey && selected?.file
    && (priceItem.name || priceItem.category || priceItem.model || priceItem.visibleDetails));
  if (!verified && salesReady && service === "live" && !search && canSearch && ["draft", "marketplace"].includes(currentView)) {
    searchPrices(itemKey, priceItem);
  }
  const current = searches.get(itemKey);
  // A nominal dollar would look like a recommendation while an automatic check is still running.
  const pending = !salesReady || Boolean(current?.controller) || (!verified && !current && canSearch && service === "checking");
  if (priceRange?.source === "placeholder" && pending) priceRange = null;
  showPriceStatus(current, canSearch, pending);
  reflectStrategy();
  renderEvidence();
}

function updatePriceService() {
  byId("pricing-consent-note").textContent = selected?.file && (service === "live" || service === "checking")
    ? "When you create a draft, the Black Box price check may send reviewed item details and relevant seller notes to OpenAI. API charges may apply." : "";
  if (currentView === "draft" || currentView === "marketplace") refreshPricing();
}

async function searchPrices(key, item) {
  const controller = new AbortController();
  const search = { controller };
  searches.set(key, search);
  // The server allows 90 seconds for research and 75 for a separate estimate when needed.
  const timeout = setTimeout(() => controller.abort(), 180000);
  try {
    const response = await fetch("./api/price-check", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        item: { ...item, notes: notesAffectEstimate(item.notes) ? item.notes : "" },
        models: { research: byId("model-research").value, estimate: byId("model-estimate").value }
      }),
      signal: controller.signal
    });
    const result = await response.json();
    if (!response.ok) {
      search.failed = typeof result?.error === "string" ? result.error : "The Black Box price check is unavailable.";
      return;
    }
    if (!Array.isArray(result?.comparables)) throw new Error();
    search.comparables = result.comparables;
    search.estimateUsd = Number.isFinite(result.estimateUsd) && result.estimateUsd > 0 ? result.estimateUsd : null;
  } catch {
    search.failed = "The Black Box price check is unavailable.";
  } finally {
    clearTimeout(timeout);
    search.controller = null;
    if (searches.get(key) === search && itemKey === key) refreshPricing();
  }
}

function keepPostedPrice() {
  if (priceCheckPending()) {
    postedWasNominal = isNominalAskingPrice();
    strategy = "posted";
    reflectStrategy();
  }
}

function initPricing() {
  for (const button of document.querySelectorAll("[data-price]")) {
    button.addEventListener("click", () => {
      if (!priceRange) return;
      expandedAskingLimit = 0;
      strategy = button.dataset.price;
      reflectStrategy();
      byId("export-status").textContent = "";
    });
  }
  const priceInput = byId("listing-price");
  function useCustomAmount() {
    strategy = "custom";
    reflectStrategy();
  }
  priceInput.addEventListener("input", useCustomAmount);
  byId("asking-price-slider").addEventListener("input", event => {
    priceInput.value = Number(event.currentTarget.value).toFixed(2);
    useCustomAmount();
  });
  Promise.allSettled(["sales-xbox.json", "sales-headphones.json"].map(async file => {
    const response = await fetch("./assets/" + file, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (!Array.isArray(data)) throw new Error();
    return data;
  })).then(results => {
    savedSales = results.filter(r => r.status === "fulfilled").flatMap(r => r.value);
    salesReady = true;
    refreshPricing();
  });
}
