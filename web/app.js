"use strict";

const byId = (id) => document.getElementById(id);
const review = byId("review-view");
const draft = byId("draft-view");
const fieldNames = ["category", "brand", "model", "color", "condition"];
const viewInfo = {
  intake: [0, "Add an item photo", "Upload a clear photo of one item, or try the studio with our sample."],
  selection: [0, "Identify your item", "Check your photo before continuing to the item details."],
  review: [1, "Review item details", "Compare the details with your photo. Correct anything you know and leave uncertain fields blank."],
  draft: [2, "Your listing draft", "Give the wording a final edit, then copy or download your listing."]
};

let service = "checking";
let selected = null;
let hasReview = false;
let previousDraft = null;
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
  currentView = name;
  const [step, title, description] = viewInfo[name];
  for (const view of Object.keys(viewInfo)) {
    byId(view + "-view").hidden = view !== name;
  }
  document.querySelectorAll(".step").forEach((node, i) => {
    node.classList.toggle("is-active", i === step);
    node.classList.toggle("is-complete", i < step);
    if (i === step) node.setAttribute("aria-current", "step");
    else node.removeAttribute("aria-current");
  });
  byId("panel-step").textContent = "Step 0" + (step + 1) + " of 03";
  byId("panel-title").textContent = title;
  byId("panel-description").textContent = description;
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
  if (selected?.file) URL.revokeObjectURL(selected.url);
  selected = null;
  hasReview = false;
  previousDraft = null;
  byId("selected-image").removeAttribute("src");
  byId("review-image").removeAttribute("src");
  byId("export-status").textContent = "";
  byId("photo-input").value = "";
  review.reset();
  draft.reset();
}

function updateSelection() {
  if (!selected) return;
  const sample = !selected.file;
  let note;
  if (hasReview) note = "Your reviewed details are ready to continue.";
  else if (sample) note = "Try the workflow with a prepared identification for this photo.";
  else if (service === "live") note = "Choose Identify photo to send this image to OpenAI for analysis.";
  else if (service === "checking") note = "Checking whether live identification is available…";
  else note = "Live identification is unavailable. You can enter the details from your photo.";
  byId("selection-note").textContent = note;
  byId("selection-source").textContent = sample ? "Sample photo" : "Your photo";
  byId("selection-name").textContent = selected.name;
  const identify = byId("identify");
  identify.hidden = !hasReview && !sample && (service === "manual" || service === "static");
  identify.disabled = busy || (!hasReview && service === "checking");
  identify.textContent = busy ? "Identifying…" : hasReview ? "Return to details" : "Identify photo";
  byId("selection-view").setAttribute("aria-busy", String(busy));
  const manual = byId("manual");
  manual.hidden = sample || hasReview;
  manual.disabled = busy;
  manual.classList.toggle("primary", identify.hidden);
  manual.classList.toggle("secondary", !identify.hidden);
}

function selectItem(item) {
  selected = item;
  byId("selected-image").src = item.url;
  updateSelection();
  showView("selection");
}

async function selectFile(file) {
  if (!file) return;
  clearItem();
  const selectedVersion = version;
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    showError("Choose a JPG, PNG or WebP image.");
    return;
  }
  if (!file.size || file.size > 8 * 1024 * 1024) {
    showError("Choose a nonempty photo that is 8 MB or smaller.");
    return;
  }
  const url = URL.createObjectURL(file);
  const preview = new Image();
  preview.src = url;
  try {
    await preview.decode();
    if (version !== selectedVersion) {
      URL.revokeObjectURL(url);
      return;
    }
    selectItem({ name: file.name, file, url });
  } catch {
    URL.revokeObjectURL(url);
    if (version === selectedVersion) showError("This photo could not be opened. Choose another image.");
  }
}

async function checkService() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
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
    if (currentView === "selection") updateSelection();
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

function displayReview(source, item, flags) {
  for (const field of fieldNames) review.elements.namedItem(field).value = item[field] || "";
  const list = byId("flag-list");
  list.replaceChildren();
  for (const text of flags) {
    const li = document.createElement("li");
    li.textContent = text;
    list.append(li);
  }
  byId("flags").hidden = !flags.length;
  byId("review-source").textContent = { sample: "Prepared sample", live: "AI identification", manual: "Manual entry" }[source];
  byId("review-image").src = selected.url;
  hasReview = true;
  showView("review");
}

async function identify() {
  if (hasReview) {
    showView("review");
    return;
  }
  if (!selected || busy) return;
  const activeVersion = version;
  const { file } = selected;
  const controller = new AbortController();
  request = controller;
  const timer = setTimeout(() => controller.abort(), 90000);
  busy = true;
  showError();
  updateSelection();
  try {
    let response;
    if (!file && service === "static") {
      response = await fetch("./assets/sample.json", { signal: controller.signal });
    } else {
      const payload = file ? { image: await asDataUrl(file) } : { demo: true };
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
      throw new Error(typeof result?.error === "string" ? result.error : "Identification failed. Please try again.");
    }
    const expectedSource = file ? "live" : "sample";
    if (result?.source !== expectedSource || !result.item ||
        !fieldNames.every((field) => typeof result.item[field] === "string") ||
        !Array.isArray(result.reviewFlags) || !result.reviewFlags.every((flag) => typeof flag === "string")) {
      throw new Error("Identification returned incomplete details. Try again or choose another photo.");
    }
    if (activeVersion === version) displayReview(result.source, result.item, result.reviewFlags);
  } catch (error) {
    if (activeVersion !== version) return;
    const message = error.name === "AbortError" ? "Identification timed out. Try again." :
      error instanceof TypeError ? "Unable to reach the identification service. Try again." : error.message;
    showError(message);
  } finally {
    clearTimeout(timer);
    if (activeVersion === version) {
      request = null;
      busy = false;
      updateSelection();
    }
  }
}

function makeDraft(item) {
  const name = [item.brand, item.model, item.category].filter(Boolean).join(" ");
  const title = name || [item.color, "item"].filter(Boolean).join(" ");
  const description = ["Selling " + (name || "this item") + "."];
  if (item.color) description.push("Color — " + item.color);
  if (item.condition) description.push("Condition — " + item.condition);
  return { title: title.charAt(0).toUpperCase() + title.slice(1), description: description.join("\n") };
}

review.addEventListener("submit", (event) => {
  event.preventDefault();
  const item = Object.fromEntries(fieldNames.map((field) => [field, review.elements.namedItem(field).value.trim()]));
  if (!Object.values(item).some(Boolean)) {
    showError("Enter at least one detail to create your listing.");
    review.elements.namedItem("category").focus();
    return;
  }
  const suggestion = makeDraft(item);
  // A return to review can update suggestions while preserving the seller's edits.
  const title = byId("listing-title"), description = byId("listing-description");
  if (!previousDraft || title.value === previousDraft.title) title.value = suggestion.title;
  if (!previousDraft || description.value === previousDraft.description) description.value = suggestion.description;
  previousDraft = suggestion;
  byId("export-status").textContent = "";
  showView("draft");
});

function exportText() {
  const title = byId("listing-title"), description = byId("listing-description");
  for (const field of [title, description]) {
    field.setCustomValidity(field.value.trim() ? "" : "Enter text before exporting.");
  }
  if (!draft.reportValidity()) return null;
  return title.value.trim() + "\n\n" + description.value.trim() + "\n";
}

function fallbackCopy(text) {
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
    byId("copy-listing").focus();
  }
}

byId("copy-listing").addEventListener("click", async () => {
  const text = exportText();
  if (!text) return;
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch {
    try { copied = fallbackCopy(text); } catch { /* Use the manual fallback below. */ }
  }
  byId("export-status").textContent = copied ? "Listing copied." : "Clipboard unavailable. Select the text to copy it, or download the listing.";
});

byId("download-listing").addEventListener("click", () => {
  const text = exportText();
  if (!text) return;
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "resellio-listing.txt";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId("export-status").textContent = "Listing download started.";
});

draft.addEventListener("submit", (event) => event.preventDefault());
draft.addEventListener("input", (event) => {
  event.target.setCustomValidity("");
  byId("export-status").textContent = "";
});
byId("choose-photo").addEventListener("click", () => byId("photo-input").click());
byId("photo-input").addEventListener("change", (event) => selectFile(event.target.files[0]));
byId("try-sample").addEventListener("click", () => {
  clearItem();
  selectItem({ name: "Over-ear headphones", file: null, url: "./assets/headphones.webp" });
});
byId("identify").addEventListener("click", identify);
byId("manual").addEventListener("click", () => displayReview("manual", {}, []));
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
  if (files.length === 1) selectFile(files[0]);
  else showError("Choose one photo per listing.");
});

checkService();
