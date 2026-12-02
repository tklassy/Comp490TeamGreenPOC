"use strict";

const byId = (id) => document.getElementById(id);
const review = byId("review-view");
const draft = byId("draft-view");
const fieldNames = ["category", "brand", "model", "color", "condition"];
const reviewedFields = ["name", ...fieldNames, "visibleDetails", "included", "notes"];
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const formatUSD = (value) => usd.format(value);
const viewInfo = {
  intake: [0, "Add item photos", "Choose a cover photo and up to four detail shots of the same item, or try the sample."],
  selection: [0, "Identify your item", "Choose a cover, arrange the photos and select how to identify the item."],
  review: [1, "Review item details", "Check each field against the photos. Add detail shots or correct the fields before creating a draft."],
  draft: [2, "Listing draft", "Review the wording and asking price, then export the listing or choose a marketplace."],
  marketplace: [3, "Choose a marketplace", "Select a marketplace and review its posting options. Posts are simulated."],
  posted: [3, "Simulated listing", "This preview is visible only in Resellio."]
};

let service = "checking";
let probingService = false;
const modelFields = ["identification", "research", "estimate"];
const selectableModels = [
  ["gpt-6.2-astra", "High - 6.2A"],
  ["gpt-6.2-sol", "Medium - 6.2S"],
  ["gpt-6.1-terra", "Low - 6.1T"]
];
let selected = null;
let hasReview = false;
let previousDraft = null;
let draftReviewSignature = "";
let furthestWorkflowStep = 0;
let recognitionValues = {};
let restoredFacts = null;
let productIntro = null;
let currentView = "intake";
let version = 0;
let request = null;
let busy = false;

function showError(message = "") {
  const box = byId("app-error");
  box.textContent = message;
  box.hidden = !message;
}

function showView(name) {
  if (name !== "review" && busy === "photo-review") {
    stopRequest();
    photoNotice("Photo check cancelled.");
  }
  currentView = name;
  const [step, title, description] = viewInfo[name];
  furthestWorkflowStep = Math.max(furthestWorkflowStep, step);
  for (const view of Object.keys(viewInfo)) {
    byId(view + "-view").hidden = view !== name;
  }
  const available = [true, hasReview, Boolean(previousDraft), Boolean(previousDraft)];
  document.querySelectorAll("[data-workflow-step]").forEach((node, i) => {
    node.disabled = !available[i];
    node.classList.toggle("is-active", i === step);
    node.classList.toggle("is-complete", i !== step && i < furthestWorkflowStep);
    if (i === step) node.setAttribute("aria-current", "step");
    else node.removeAttribute("aria-current");
  });
  byId("panel-step").textContent = "Step 0" + (step + 1) + " of 04";
  byId("panel-title").textContent = title;
  byId("panel-description").textContent = description;
  if (name === "review") { updatePriceService(); renderPhotoGalleries(); }
  showError();
  byId("panel-title").focus();
}

function stopRequest() {
  version++;
  request?.abort();
  request = null;
  busy = false;
}

function clearItem() {
  stopRequest();
  if (typeof resetMarketplace === "function") resetMarketplace();
  resetListingPhotos();
  for (const task of modelFields) byId("model-" + task).selectedIndex = 0;
  byId("advanced-models").open = false;
  hasReview = false;
  previousDraft = null;
  draftReviewSignature = "";
  furthestWorkflowStep = 0;
  recognitionValues = {};
  restoredFacts = null;
  productIntro = null;
  resetPricing();
  byId("selected-image").removeAttribute("src");
  byId("review-image").removeAttribute("src");
  byId("export-status").textContent = "";
  byId("photo-input").value = "";
  review.reset();
  draft.reset();
}

function updateSelection() {
  if (!selected) return;
  renderPhotoGalleries();
  const method = byId("identification-method");
  const count = getListingPhotos().length;
  const canIdentify = service === "live";
  method.querySelector('[value="live"]').disabled = !canIdentify;
  method.value = canIdentify && selected.method !== "manual" ? "live" : "manual";
  const notes = {
    live: "Select Start to check " + (count === 1 ? "your photo" : "your photos") + " with Black Box.",
    manual: selected.example && count === 1 ? "Start opens the sample’s prepared details for you to edit."
      : "Start opens the item details for you to enter."
  };
  byId("selection-source").textContent = count > 1 ? "Cover photo" : selected.example ? "Sample photo" : "Your photo";
  byId("selection-name").textContent = selected.name;
  byId("selection-note").textContent = busy ? "Preparing item details." : hasReview ?
    "Return to the item details to continue editing." : notes[method.value];
  byId("identification-key-box").hidden = canIdentify || hasReview;
  method.disabled = Boolean(busy || hasReview);
  byId("identification-method-field").hidden = hasReview;
  for (const task of modelFields) byId("model-" + task).disabled = Boolean(busy || hasReview);
  const start = byId("identify");
  start.disabled = Boolean(busy || readingPhotos);
  start.textContent = busy ? "Starting…" : hasReview ? "Return to details" : "Start";
  byId("selection-view").setAttribute("aria-busy", String(Boolean(busy)));
  byId("change-photo").textContent = busy ? "Cancel and change photo" : "Change photo";
}

async function startSelected() {
  if (!selected || busy || readingPhotos || currentView !== "selection") return;
  if (hasReview) { showView("review"); return; }
  const method = byId("identification-method").value;
  if (method === "manual") {
    if (selected.example && getListingPhotos().length === 1) return identify("sample");
    return displayReview("manual", {}, []);
  }
  if (method !== "live" || service !== "live") return;
  const activeVersion = version;
  if (!selected.file) await loadSamplePhoto();
  if (activeVersion !== version || !selected?.file || currentView !== "selection") return;
  return identify("live");
}

function selectItem(item) {
  replaceListingPhotos([item]);
  updateSelection();
  showView("selection");
}

async function loadSamplePhoto() {
  if (!selected?.example || selected.file || hasReview || busy) return;
  const activeVersion = version;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  request = controller;
  busy = "sample-photo";
  showError();
  updateSelection();
  try {
    const response = await fetch(selected.url, { signal: controller.signal });
    if (!response.ok) throw new Error();
    const image = await response.blob();
    if (!image.size || image.size > 8 * 1024 * 1024) throw new Error();
    const header = await image.slice(0, 12).arrayBuffer();
    const tag = String.fromCharCode(...new Uint8Array(header));
    if (!tag.startsWith("RIFF") || tag.slice(8, 12) !== "WEBP") throw new Error();
    if (activeVersion !== version) return;
    const file = new File([image], "headphones.webp", { type: "image/webp" });
    selected.file = file;
  } catch {
    if (activeVersion === version) showError("The sample photo could not be opened. Load the sample details or choose another photo.");
  } finally {
    clearTimeout(timer);
    if (activeVersion === version) {
      request = null;
      busy = false;
      updateSelection();
    }
  }
}

function updateConnection() {
  const messages = {
    live: "The local server has an OpenAI API key.",
    manual: "To connect, choose Enter API Key in the launcher, select Save key, then check the connection here.",
    static: "To use Black Box identification, start the local server and configure an OpenAI API key."
  };
  byId("connection-hint").textContent = probingService ? "Checking for an API key…" : messages[service];
  byId("check-connection").disabled = probingService;
  byId("recheck-identification-key").disabled = probingService;
  byId("identification-key-note").textContent = probingService ? "Checking the API key configuration…"
    : "Enter a valid API key in the launcher to use Black Box identification.";
  updatePriceService();
}

async function checkService() {
  if (probingService) return;
  probingService = true;
  updateConnection();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch("./api/status", { signal: controller.signal, cache: "no-store" });
    if (!response.ok) throw new Error();
    const status = await response.json();
    if (typeof status.liveEnabled !== "boolean") throw new Error();
    service = status.liveEnabled ? "live" : "manual";
  } catch {
    service = "static";
  } finally {
    clearTimeout(timer);
    probingService = false;
    updateConnection();
    if (selected) updateSelection();
  }
}

function asDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("The photo could not be read. Choose it again."));
    reader.readAsDataURL(file);
  });
}

function displayReview(source, item, flags, hints) {
  const values = { ...item, visibleDetails: hints?.visibleDetails || "" };
  productIntro = hints?.productSummary ? { summary: hints.productSummary, item: values } : null;
  draftReviewSignature = "";
  rememberPhotoPrice(values, hints?.estimatedPriceUsd, source === "live");
  for (const field of [...fieldNames, "visibleDetails"]) {
    const input = review.elements.namedItem(field);
    const value = values[field] || "";
    input.value = value;
    recognitionValues[field] = value;
  }
  setReviewFlags(flags);
  byId("review-source").textContent = {
    sample: "Prepared sample", live: "Black Box identification", manual: "Manual entry"
  }[source];
  byId("review-image").src = selected.url;
  if (!hasReview) markPhotosReviewed(getListingPhotos());
  hasReview = true;
  showView("review");
}

function setReviewFlags(flags) {
  const list = byId("flag-list");
  list.replaceChildren(...flags.map(text => {
    const li = document.createElement("li");
    li.textContent = text;
    return li;
  }));
  byId("flags").hidden = !flags.length;
}

async function identify(mode, supplemental = false) {
  if (hasReview && !supplemental) {
    showView("review");
    return;
  }
  if (!selected || busy || readingPhotos) return;
  const activeVersion = version;
  const supplementalCheck = supplemental ? additionalPhotoCheck() : null;
  if (supplemental && (mode !== "live" || service !== "live" || currentView !== "review" || !hasReview || !supplementalCheck.additions.length)) return;
  const photos = supplemental ? supplementalCheck.inputs : getListingPhotos();
  const controller = new AbortController();
  request = controller;
  const timer = setTimeout(() => controller.abort(), 105000);
  busy = supplemental ? "photo-review" : mode;
  if (supplemental) {
    closePhotoSuggestions();
    const count = supplementalCheck.additions.length;
    photoNotice("Checking " + count + (count === 1 ? " additional photo" : " additional photos") +
      (photos.length > count ? " with one earlier photo for context." : "."));
  }
  showError();
  updateSelection();
  try {
    let response;
    if (mode === "sample") {
      response = await fetch("./assets/sample.json", { signal: controller.signal });
    } else {
      const images = await Promise.all(photos.map(photo => listingPhotoDataUrl(photo, controller.signal)));
      const payload = images.length === 1 ? { image: images[0] } : { images };
      payload.modelSelection = byId("model-identification").value;
      if (activeVersion !== version) return;
      response = await fetch("./api/identify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
    }
    const result = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(typeof result?.error === "string" ? result.error : "Identification failed. Try again.");
    }
    if (result?.source !== mode || !result.item ||
        !fieldNames.every((field) => typeof result.item[field] === "string") ||
        !Array.isArray(result.reviewFlags) || !result.reviewFlags.every((flag) => typeof flag === "string")) {
      throw new Error("Identification returned incomplete details. Try again or choose another photo.");
    }
    if (activeVersion === version) {
      const hints = parseListingHints(result);
      if (supplemental) {
        markPhotosReviewed(supplementalCheck.additions);
        presentPhotoSuggestions(result, hints);
      }
      else displayReview(result.source, result.item, result.reviewFlags, hints);
    }
  } catch (error) {
    if (activeVersion !== version) return;
    const message = error.name === "AbortError" ? "Identification timed out. Try again." :
      error instanceof TypeError ? "Unable to reach the identification service. Try again." : error.message;
    if (supplemental) photoNotice(message);
    else showError(message);
  } finally {
    clearTimeout(timer);
    if (activeVersion === version) {
      request = null;
      busy = false;
      updateSelection();
    }
  }
}

function readReviewFields() {
  return Object.fromEntries(reviewedFields.map((field) => [field, review.elements.namedItem(field).value.trim()]));
}

function readReviewedItem() {
  const fields = readReviewFields();
  const reviewed = sellerReviewedItem(fields, recognitionValues);
  if (restoredFacts && reviewed.name && identityWords(reviewed.name) !== identityWords(restoredFacts.name)) {
    return sellerReviewedItem(reviewed, restoredFacts);
  }
  return reviewed;
}

// Account history stores effective seller-reviewed facts, including name-only items.
function restoreReviewFields(fields = {}) {
  recognitionValues = {};
  restoredFacts = sellerReviewedItem(fields);
  productIntro = null;
  rememberPhotoPrice({}, null, false);
  for (const field of reviewedFields) {
    review.elements.namedItem(field).value = typeof fields[field] === "string" ? fields[field] : "";
  }
  byId("flag-list").replaceChildren();
  byId("flags").hidden = true;
  byId("review-source").textContent = "Saved listing";
  hasReview = true;
}

function openDraftFromReview() {
  const item = readReviewedItem();
  if (!Object.values(item).some(Boolean)) {
    if (currentView !== "review") showView("review");
    showError("Enter at least one detail to create your listing.");
    review.elements.namedItem("name").focus();
    return false;
  }
  // The optional introduction describes the recognized product. A corrected identity
  // or design feature needs fresh copy. Only seller-reviewed fields go to the price check.
  const sameProduct = productIntro && (!item.name || sellerNameMatchesRecognition(item.name, productIntro.item)) &&
    ["category", "brand", "model", "visibleDetails"].every(
    field => item[field].toLowerCase() === (productIntro.item[field] || "").trim().toLowerCase()
  );
  const suggestion = makeDraft(sameProduct ? { ...item, productSummary: productIntro.summary } : item);
  // A return to review can update suggestions while preserving the seller's edits.
  const title = byId("listing-title"), description = byId("listing-description");
  const renamed = previousDraft && item.name !== (previousDraft.sellerName || "");
  if (!previousDraft || renamed || title.value === previousDraft.title) title.value = suggestion.title;
  if (!previousDraft || renamed || description.value === previousDraft.description) description.value = suggestion.description;
  previousDraft = { ...suggestion, sellerName: item.name };
  draftReviewSignature = JSON.stringify(item);
  byId("export-status").textContent = "";
  showView("draft");
  priceReviewedItem(item);
  return true;
}

review.addEventListener("submit", (event) => {
  event.preventDefault();
  openDraftFromReview();
});

document.querySelector(".step-list").addEventListener("click", event => {
  const button = event.target.closest("[data-workflow-step]");
  if (!button || button.disabled) return;
  const target = button.dataset.workflowStep;
  if (target === "photo") {
    updateSelection();
    showView(selected ? "selection" : "intake");
    return;
  }
  if (target === "review") {
    showView("review");
    return;
  }
  if (!previousDraft || target === currentView) return;
  // A navigation jump commits changed details through the same path as the review form.
  // Returning to an unchanged draft preserves the seller's wording and price selection.
  if (draftReviewSignature !== JSON.stringify(readReviewedItem())) {
    if (!openDraftFromReview()) return;
  } else if (currentView !== "draft") {
    showView("draft");
  }
  if (target === "marketplace") byId("choose-marketplace").click();
});

function exportText() {
  const title = byId("listing-title"), description = byId("listing-description");
  for (const field of [title, description]) {
    field.setCustomValidity(field.value.trim() ? "" : "Enter text before exporting.");
  }
  if (!draft.reportValidity()) return null;
  const price = byId("listing-price");
  const priceNote = isNominalAskingPrice() ? " (placeholder price, market value unknown)" : "";
  const priceLine = price.value ? "\nAsking price (USD): " + formatUSD(price.valueAsNumber) + priceNote : "";
  return title.value.trim() + priceLine + "\n\n" + description.value.trim() + "\n";
}

function fallbackCopy(text, trigger) {
  const textBox = document.createElement("textarea");
  textBox.value = text;
  textBox.readOnly = true;
  textBox.style.position = "fixed";
  textBox.style.opacity = "0";
  document.body.append(textBox);
  textBox.select();
  try {
    return document.execCommand("copy");
  } finally {
    textBox.remove();
    trigger.focus();
  }
}

async function copyText(text, trigger) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try { return fallbackCopy(text, trigger); } catch { return false; }
  }
}

byId("copy-listing").addEventListener("click", async () => {
  const text = exportText();
  if (!text) return;
  const copied = await copyText(text, byId("copy-listing"));
  byId("export-status").textContent = copied ? "Listing copied." : "Clipboard unavailable. Select the text to copy it, or download the listing.";
});

byId("download-listing").addEventListener("click", () => {
  const text = exportText();
  if (!text) return;
  downloadBlob(new Blob([text], { type: "text/plain;charset=utf-8" }), "resellio-listing.txt");
  byId("export-status").textContent = "Listing download started.";
});

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exactKeys(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function parseListingHints(result) {
  if (!Object.hasOwn(result, "listingHints")) return null;
  const hints = result.listingHints;
  const keys = ["visibleDetails", "estimatedPriceUsd"];
  if ((!exactKeys(hints, keys) && !exactKeys(hints, [...keys, "productSummary"])) ||
      typeof hints.visibleDetails !== "string" || hints.visibleDetails.length > 600) {
    throw new Error("Identification returned incomplete listing suggestions. Try again or enter the details manually.");
  }
  const amount = hints.estimatedPriceUsd;
  if (Object.hasOwn(hints, "productSummary") && (typeof hints.productSummary !== "string" || hints.productSummary.length > 350)) {
    throw new Error("The product summary must be text of up to 350 characters.");
  }
  if (amount !== null && (!Number.isFinite(amount) || amount <= 0 || amount > 1000000 ||
      Number(amount.toFixed(2)) !== amount)) {
    throw new Error("The estimated price must be a USD amount from 0.01 to 1,000,000 with up to two decimal places, or null if unknown.");
  }
  return { visibleDetails: hints.visibleDetails.trim(), estimatedPriceUsd: amount, productSummary: (hints.productSummary || "").trim() };
}

draft.addEventListener("submit", (event) => event.preventDefault());
draft.addEventListener("input", (event) => {
  event.target.setCustomValidity("");
  byId("export-status").textContent = "";
});
byId("choose-photo").addEventListener("click", () => byId("photo-input").click());
byId("photo-input").addEventListener("change", (event) => addListingPhotoFiles(event.target.files, true));
byId("try-sample").addEventListener("click", () => {
  clearItem();
  selectItem({ name: "Over-ear headphones", example: true, file: null, url: "./assets/headphones.webp" });
});
byId("identify").addEventListener("click", startSelected);
byId("identification-method").addEventListener("change", event => {
  if (selected) selected.method = event.target.value;
  updateSelection();
});
byId("back-photo").addEventListener("click", () => { updateSelection(); showView("selection"); });
byId("back-review").addEventListener("click", () => showView("review"));
function startOver() {
  clearItem();
  showView("intake");
}
byId("change-photo").addEventListener("click", startOver);
byId("new-listing").addEventListener("click", startOver);

const zone = byId("upload-zone");
let dragDepth = 0;
zone.addEventListener("dragenter", (event) => {
  event.preventDefault();
  dragDepth++;
  zone.classList.add("is-dragging");
});
zone.addEventListener("dragover", (event) => event.preventDefault());
zone.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) zone.classList.remove("is-dragging");
});
zone.addEventListener("drop", (event) => {
  event.preventDefault();
  dragDepth = 0;
  zone.classList.remove("is-dragging");
  const files = event.dataTransfer.files;
  addListingPhotoFiles(files, true);
});

for (const task of modelFields) {
  const select = byId("model-" + task);
  for (const [id, label] of selectableModels) select.add(new Option(label, id));
}
byId("check-connection").addEventListener("click", checkService);
byId("recheck-identification-key").addEventListener("click", checkService);
initPhotoGalleries();
initPricing();
checkService();
