"use strict";

const maxListingPhotos = 5;
const photoMiB = 1024 * 1024;
let orderedPhotos = [];
let photoImport = 0;
let readingPhotos = false;
let pendingSuggestions = null;
let reviewedPhotoKeys = new Set();

function getListingPhotos() {
  return orderedPhotos.slice();
}

function photoKey(photo) {
  return photo.reviewKey || (photo.file ? JSON.stringify([photo.file.name, photo.file.size, photo.file.lastModified, photo.file.type]) : photo.url);
}

async function filePhotoKey(photo) {
  if (globalThis.crypto?.subtle && photo.file?.arrayBuffer) {
    try {
      const digest = await crypto.subtle.digest("SHA-256", await photo.file.arrayBuffer());
      return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    } catch { /* File metadata still identifies a reselected file in this browser. */ }
  }
  return photoKey(photo);
}

function markPhotosReviewed(photos) {
  for (const photo of photos) reviewedPhotoKeys.add(photoKey(photo));
}

function additionalPhotoCheck() {
  const seen = new Set(reviewedPhotoKeys);
  const additions = orderedPhotos.filter(photo => {
    const key = photoKey(photo);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const reference = additions.length && orderedPhotos.find(photo => reviewedPhotoKeys.has(photoKey(photo)));
  return { additions, inputs: reference ? [reference, ...additions] : additions };
}

function photoNotice(message) {
  document.querySelectorAll("[data-photo-message]").forEach(node => {
    if (node.textContent !== message) node.textContent = message;
  });
}

function closePhotoSuggestions() {
  pendingSuggestions = null;
  byId("photo-suggestions").hidden = true;
  byId("photo-suggestions-list").replaceChildren();
}

function renderPhotoGalleries() {
  const lock = Boolean(busy || readingPhotos);
  for (const gallery of document.querySelectorAll(".photo-gallery")) {
    const list = gallery.querySelector("[data-photo-list]");
    list.replaceChildren();
    orderedPhotos.forEach((photo, index) => {
      const row = document.createElement("li");
      row.dataset.photoIndex = String(index);
      const image = document.createElement("img");
      image.src = photo.url;
      image.alt = "";
      const info = document.createElement("div");
      info.className = "gallery-photo-info";
      const name = document.createElement("strong");
      name.textContent = photo.name;
      const order = document.createElement("small");
      order.textContent = index === 0 ? "Cover photo" : "Photo " + (index + 1);
      info.append(name, order);
      const actions = document.createElement("div");
      actions.className = "gallery-photo-actions";
      actions.hidden = orderedPhotos.length === 1;
      for (const [action, label, unavailable] of [
        ["cover", "Make cover", index === 0], ["earlier", "Move earlier", index === 0],
        ["later", "Move later", index === orderedPhotos.length - 1], ["remove", "Remove", orderedPhotos.length === 1]
      ]) {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.photoAction = action;
        button.textContent = label;
        button.setAttribute("aria-label", label + " · " + photo.name);
        button.disabled = lock || unavailable;
        if (action === "remove" && unavailable) button.title = "Add another photo before removing the cover.";
        actions.append(button);
      }
      row.append(image, info, actions);
      list.append(row);
    });
    gallery.querySelector("[data-photo-count]").textContent = orderedPhotos.length + " of " + maxListingPhotos;
    gallery.querySelector("[data-add-photos]").disabled = lock || orderedPhotos.length >= maxListingPhotos;
  }
  const recheck = document.querySelector("[data-recheck-photos]");
  const hasAdditional = hasReview && additionalPhotoCheck().additions.length > 0;
  recheck.hidden = !hasAdditional;
  recheck.disabled = lock || service !== "live";
  byId("photo-recheck-note").hidden = !hasAdditional || service === "live";
  const checkConnection = byId("review-check-connection");
  checkConnection.hidden = !hasAdditional || service === "live";
  checkConnection.disabled = probingService || lock;
  recheck.setAttribute("aria-describedby", hasAdditional && service !== "live" ? "photo-recheck-note" : "");
  byId("cancel-photo-check").hidden = busy !== "photo-review";
}

function replaceListingPhotos(photos) {
  const previous = orderedPhotos;
  const method = selected?.method;
  orderedPhotos = photos;
  selected = photos[0] || null;
  if (selected) {
    if (method) selected.method = method;
    for (const id of ["selected-image", "review-image"]) byId(id).src = selected.url;
  }
  closePhotoSuggestions();
  photoNotice("");
  renderPhotoGalleries();
  document.dispatchEvent(new Event("resellio-photos-updated"));
  const kept = new Set(photos.map(photo => photo.url));
  for (const photo of previous) {
    if (photo.url.startsWith("blob:") && !kept.has(photo.url)) URL.revokeObjectURL(photo.url);
  }
}

function resetListingPhotos() {
  photoImport++;
  readingPhotos = false;
  reviewedPhotoKeys = new Set();
  replaceListingPhotos([]);
}

function restoreListingPhotos(entries) {
  const photos = entries.map(({photo: url, photoName}) => {
    const example = url === "./assets/headphones.webp";
    const name = photoName || (example ? "headphones.webp" : "listing.jpg");
    const bytes = example ? null : Uint8Array.from(atob(url.split(",")[1]), char => char.charCodeAt(0));
    return { name, url, example, file: example ? null : new File([bytes], name, { type: "image/jpeg" }) };
  });
  photoImport++;
  readingPhotos = false;
  const baseline = reviewedPhotoKeys;
  markPhotosReviewed(photos);
  for (const photo of photos.filter(entry => entry.file)) {
    filePhotoKey(photo).then(key => {
      photo.reviewKey = key;
      baseline.add(key);
      if (baseline === reviewedPhotoKeys && hasReview) renderPhotoGalleries();
    });
  }
  replaceListingPhotos(photos);
}

async function addListingPhotoFiles(files, initial = false) {
  const incoming = Array.from(files || []);
  if (!incoming.length || busy || (readingPhotos && !initial)) return;
  if (initial && currentView !== "intake") return;
  if (!initial && !["selection", "review"].includes(currentView)) return;
  if (initial) clearItem();
  const ticket = ++photoImport;
  const incomingBytes = incoming.reduce((sum, file) => sum + file.size, 0);
  const created = [];
  readingPhotos = true;
  renderPhotoGalleries();
  updateSelection();
  photoNotice("Opening photos…");
  try {
    if (incoming.length + orderedPhotos.length > maxListingPhotos) throw new Error("A listing can have up to five photos. Choose fewer photos.");
    if (incoming.some(file => !["image/png", "image/jpeg", "image/webp"].includes(file.type))) throw new Error("Choose JPG, PNG or WebP images.");
    if (incoming.some(file => !file.size || file.size > 8 * photoMiB)) throw new Error("Each photo must be a nonempty file up to 8 MiB.");
    let total = incomingBytes;
    for (const photo of orderedPhotos) {
      if (!photo.file && photo.byteSize === undefined) {
        const response = await fetch(photo.url);
        if (!response.ok) throw new Error("The existing photo could not be opened. Try adding these photos again.");
        photo.byteSize = (await response.blob()).size;
      }
      total += photo.file?.size ?? photo.byteSize;
    }
    if (ticket !== photoImport) return;
    if (total > 20 * photoMiB) throw new Error("Choose photos totaling 20 MiB or less.");
    for (const file of incoming) {
      const url = URL.createObjectURL(file);
      const photo = { name: file.name, url, file };
      created.push(photo);
      const preview = new Image();
      preview.src = url;
      try { await preview.decode(); } catch { throw new Error("Could not open " + file.name + ". Choose a different image."); }
      photo.reviewKey = await filePhotoKey(photo);
      if (ticket !== photoImport) return;
    }
    replaceListingPhotos([...orderedPhotos, ...created]);
    created.length = 0;
    showError();
    photoNotice(incoming.length === 1 ? "Photo added." : incoming.length + " photos added.");
    if (initial) showView("selection");
  } catch (error) {
    if (ticket === photoImport) {
      photoNotice(initial ? "" : error.message);
      if (initial) showError(error.message);
    }
  } finally {
    for (const photo of created) URL.revokeObjectURL(photo.url);
    if (ticket === photoImport) {
      readingPhotos = false;
      renderPhotoGalleries();
      updateSelection();
    }
  }
}

async function listingPhotoDataUrl(photo, signal) {
  if (photo.url.startsWith("data:image/")) return photo.url;
  if (photo.file) return asDataUrl(photo.file);
  if (photo.url !== "./assets/headphones.webp") throw new Error("Choose the photo again before identifying it.");
  const response = await fetch(photo.url, { signal });
  if (!response.ok) throw new Error("The sample photo could not be opened.");
  return asDataUrl(await response.blob());
}

function presentPhotoSuggestions(result, hints) {
  const values = { ...result.item, visibleDetails: hints?.visibleDetails || "" };
  const fields = {};
  const labels = { category: "Category", brand: "Brand", model: "Model", color: "Color", condition: "Condition", visibleDetails: "Visible features", reviewFlags: "Checks before listing" };
  const list = byId("photo-suggestions-list");
  list.replaceChildren();
  const flags = Array.from(byId("flag-list").children, row => row.textContent);
  for (const field of [...fieldNames, "visibleDetails", "reviewFlags"]) {
    const value = (field === "reviewFlags" ? result.reviewFlags.join("\n") : values[field]).trim();
    const current = field === "reviewFlags" ? flags.join("\n") : review.elements.namedItem(field).value.trim();
    if (!value || current === value) continue;
    fields[field] = { current, value };
    const row = document.createElement("li"), label = document.createElement("label"), input = document.createElement("input");
    input.type = "checkbox";
    input.dataset.photoField = field;
    input.checked = !current;
    const text = document.createElement("span");
    const title = document.createElement("strong");
    title.textContent = labels[field];
    const suggestion = document.createElement("span");
    suggestion.textContent = value;
    text.append(title, suggestion);
    if (current) {
      const previous = document.createElement("small");
      previous.textContent = "Current value: " + current;
      text.append(previous);
    }
    label.append(input, text);
    row.append(label);
    list.append(row);
  }
  if (!Object.keys(fields).length) {
    closePhotoSuggestions();
    photoNotice("Photo check complete. The photos did not suggest changes to the current details.");
    return;
  }
  pendingSuggestions = { fields, values, flags: result.reviewFlags, hints };
  byId("photo-suggestions").hidden = false;
  photoNotice("Photo check complete. Choose which suggestions to apply.");
  list.querySelector("input").focus();
}

function applyPhotoSuggestions() {
  if (!pendingSuggestions) return;
  const {fields, values, flags, hints} = pendingSuggestions;
  let applied = 0, changed = 0;
  for (const choice of byId("photo-suggestions-list").querySelectorAll("input:checked")) {
    const field = choice.dataset.photoField;
    if (field === "reviewFlags") {
      setReviewFlags(flags);
    } else {
      const input = review.elements.namedItem(field);
      if (input.value.trim() !== fields[field].current) { changed++; continue; }
      input.value = fields[field].value;
      recognitionValues[field] = input.value;
    }
    applied++;
  }
  if (applied) {
    draftReviewSignature = "";
    byId("review-source").textContent = "Reviewed with Black Box";
    // Use an accompanying price/summary only when its item matches the seller's final review.
    if ([...fieldNames,"visibleDetails"].every(field => (values[field] || "") === review.elements.namedItem(field).value.trim())) {
      productIntro = hints?.productSummary ? { summary: hints.productSummary, item: values } : null;
      rememberPhotoPrice(values, hints?.estimatedPriceUsd, true);
    }
  }
  closePhotoSuggestions();
  photoNotice((applied ? "Applied " + applied + (applied === 1 ? " suggestion." : " suggestions.") : "No suggestions applied.")
    + (changed ? " Your newer edits were kept." : ""));
  focusReviewPhotoControl();
}

function focusReviewPhotoControl() {
  const button = document.querySelector("[data-recheck-photos]");
  const gallery = byId("review-gallery");
  const next = button.hidden || button.disabled
    ? gallery.querySelector("[data-add-photos]:enabled") || gallery.querySelector("[data-photo-action]:enabled") : button;
  next?.focus();
}

function initPhotoGalleries() {
  for (const gallery of document.querySelectorAll(".photo-gallery")) {
    gallery.querySelector("[data-add-photos]").addEventListener("change", e => {
      const files = Array.from(e.target.files);
      e.target.value = "";
      addListingPhotoFiles(files);
    });
    gallery.addEventListener("dragover", e => e.preventDefault());
    gallery.addEventListener("drop", e => { e.preventDefault(); addListingPhotoFiles(e.dataTransfer.files); });
    gallery.addEventListener("click", e => {
      const button = e.target.closest("[data-photo-action]");
      if (!button || button.disabled || busy || readingPhotos) return;
      const index = Number(button.closest("li").dataset.photoIndex), action = button.dataset.photoAction;
      const next = orderedPhotos.slice();
      const [photo] = next.splice(index, 1);
      const destination = action === "cover" ? 0 : action === "earlier" ? index - 1 : index + 1;
      if (action !== "remove") next.splice(destination, 0, photo);
      replaceListingPhotos(next);
      updateSelection();
      photoNotice(action === "remove" ? photo.name + " removed." : photo.name + " is now photo " + (destination + 1) + ".");
      const focusIndex = action === "remove" ? Math.min(index, next.length - 1) : destination;
      const row = gallery.querySelector('[data-photo-index="' + focusIndex + '"]');
      (row?.querySelector("button:enabled") || gallery.querySelector("[data-add-photos]")).focus();
    });
  }
  document.querySelector("[data-recheck-photos]").addEventListener("click", () => {
    if (service === "live" && currentView === "review" && hasReview && additionalPhotoCheck().additions.length) identify("live", true);
  });
  byId("cancel-photo-check").addEventListener("click", () => {
    if (busy !== "photo-review") return;
    stopRequest(); updateSelection(); photoNotice("Photo check cancelled."); focusReviewPhotoControl();
  });
  byId("review-check-connection").addEventListener("click", checkService);
  byId("apply-photo-suggestions").addEventListener("click", applyPhotoSuggestions);
  byId("dismiss-photo-suggestions").addEventListener("click", () => {
    closePhotoSuggestions(); photoNotice("Suggestions dismissed."); focusReviewPhotoControl();
  });
}
