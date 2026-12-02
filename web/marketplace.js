"use strict";

const marketForm = byId("market-form");
const marketChoices = byId("market-choices");
const marketNames = { ebay: "eBay", facebook: "Facebook Marketplace", offerup: "OfferUp" };
const sharedMarketInputs = [
  [byId("market-title"), byId("listing-title")],
  [byId("market-description"), byId("listing-description")],
  [byId("market-price"), byId("listing-price")]
];
const marketItemLabels = {
  name: "Item name", category: "Category", brand: "Brand", model: "Model", color: "Color", condition: "Condition",
  included: "Included items", notes: "Seller notes", visibleDetails: "Visible features"
};

function selectedMarketplace() {
  return marketChoices.querySelector("input:checked")?.value;
}

function updateDestination() {
  const destination = selectedMarketplace();
  const label = marketNames[destination];
  marketForm.hidden = !destination;
  byId("mock-post").hidden = !destination;
  byId("market-banner").hidden = !destination;
  for (const [panel, banner] of [["marketplace-view", "market-banner"], ["posted-view", "posted-branding"]]) {
    const masthead = byId(banner);
    const image = masthead.querySelector(".destination-mark");
    masthead.querySelector(".destination-name").textContent = label || "";
    if (destination) {
      byId(panel).dataset.destination = destination;
      const asset = "./assets/marketplaces/" + destination + ".svg";
      if (image.getAttribute("src") !== asset) image.src = asset;
      image.alt = destination === "facebook" ? "" : label;
    } else {
      delete byId(panel).dataset.destination;
      image.removeAttribute("src");
      image.alt = "";
    }
  }
  if (!destination) return;
  byId("market-form-title").textContent = label + " listing";
  byId("market-options-title").textContent = label + " options";
  byId("mock-post").textContent = "Preview " + label + " listing";
  for (const group of marketForm.querySelectorAll("[data-market]")) {
    group.hidden = group.dataset.market !== destination;
    for (const input of group.querySelectorAll("select")) input.disabled = group.hidden;
  }
}

function renderFacts(list, facts) {
  list.replaceChildren();
  for (const [label, value] of facts) {
    const row = document.createElement("div");
    const term = document.createElement("dt");
    const detail = document.createElement("dd");
    term.textContent = label;
    detail.textContent = value;
    row.append(term, detail);
    list.append(row);
  }
}

function renderListingGallery(prefix) {
  const photos = getListingPhotos();
  const main = byId(prefix + "-photo");
  const rail = byId(prefix + "-thumbnails");
  rail.replaceChildren();
  rail.hidden = photos.length < 2;
  if (!photos.length) {
    main.removeAttribute("src");
    return;
  }
  function display(index) {
    const photo = photos[index];
    main.src = photo.url;
    main.alt = "Listing photo " + (index + 1) + " of " + photos.length + ", " + photo.name;
    if (prefix === "market") byId("market-filename").textContent = photo.name;
    for (const [i, button] of Array.from(rail.children).entries()) {
      button.setAttribute("aria-pressed", String(i === index));
    }
  }
  if (!rail.hidden) {
    photos.forEach((photo, i) => {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("aria-label", "View photo " + (i + 1) + ", " + photo.name);
      const thumb = document.createElement("img");
      thumb.src = photo.url;
      thumb.alt = "";
      button.append(thumb);
      button.addEventListener("click", () => display(i));
      rail.append(button);
    });
  }
  display(0);
}

function resetMarketplace() {
  publication = newPublication();
  if (typeof renderSavedPriceEditor === "function") renderSavedPriceEditor();
  marketForm.reset();
  for (const radio of marketChoices.querySelectorAll("input")) radio.checked = false;
  for (const [input] of sharedMarketInputs) input.setCustomValidity("");
  byId("market-photo").removeAttribute("src");
  byId("posted-photo").removeAttribute("src");
  for (const rail of [byId("market-thumbnails"), byId("posted-thumbnails")]) {
    rail.hidden = true;
    rail.replaceChildren();
  }
  byId("market-filename").textContent = "";
  byId("posted-market").textContent = "";
  byId("posted-title").textContent = "";
  byId("market-item").replaceChildren();
  byId("posted-price").textContent = "";
  byId("posted-price-note").hidden = true;
  byId("market-price-note").hidden = true;
  byId("posted-facts").replaceChildren();
  byId("marketplace-view").querySelector("details").open = true;
  updateDestination();
}

function validateWording(title, description) {
  for (const field of [title, description]) {
    field.setCustomValidity(field.value.trim() ? "" : "Enter a title and description before previewing the listing.");
  }
}

function reviewedMarketFacts() {
  const item = readReviewedItem();
  const facts = [];
  for (const [key, label] of Object.entries(marketItemLabels)) {
    const value = Array.isArray(item[key]) ? item[key].join(", ") : item[key];
    if (value || fieldNames.includes(key)) facts.push([label, value || "Unspecified"]);
  }
  return facts;
}

byId("choose-marketplace").addEventListener("click", () => {
  validateWording(byId("listing-title"), byId("listing-description"));
  if (!draft.reportValidity()) return;
  for (const [marketInput, draftInput] of sharedMarketInputs) {
    marketInput.value = draftInput.value;
    marketInput.setCustomValidity("");
  }
  renderListingGallery("market");
  renderFacts(byId("market-item"), reviewedMarketFacts());
  updateDestination();
  updateMarketPriceNote();
  showView("marketplace");
});

function updateMarketPriceNote() {
  byId("market-price-note").hidden = !isNominalAskingPrice();
  const status = byId("market-lookup-status");
  const source = byId("lookup-status");
  status.hidden = source.hidden;
  status.classList.toggle("price-pending", source.dataset.state === "checking");
  status.classList.toggle("post-success", source.dataset.state === "complete");
  status.classList.toggle("post-error", source.dataset.state === "error");
  if (status.textContent !== source.textContent) status.textContent = source.textContent;
}

document.addEventListener("resellio-price-updated", updateMarketPriceNote);

for (const [marketInput, draftInput] of sharedMarketInputs) {
  marketInput.addEventListener("input", () => {
    marketInput.setCustomValidity("");
    draftInput.value = marketInput.value;
    draftInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
marketChoices.addEventListener("change", updateDestination);
byId("market-back").addEventListener("click", () => showView("draft"));
byId("market-edit-details").addEventListener("click", () => showView("review"));
byId("posted-back").addEventListener("click", () => showView("marketplace"));
byId("posted-new").addEventListener("click", startOver);

// One publication follows the current item through previews, edits, and save retries.
function newPublication() {
  return { id: null, updatedAt: "", original: null, record: null, photoCache: new Map(), saved: "", savedSources: [],
    guest: "", guestSources: [], busy: false, conflict: false, error: "" };
}
let publication = newPublication();

function previewValues() {
  const options = {};
  for (const select of marketForm.querySelectorAll("select:enabled")) options[select.id] = select.value;
  return {
    marketplace: selectedMarketplace(), title: byId("market-title").value.trim(),
    description: byId("market-description").value.trim(), price: byId("market-price").valueAsNumber,
    nominal: Boolean(isNominalAskingPrice()), item: readReviewedItem(), options, photoName: selected.name.trim()
  };
}

function listingSignature(listing) {
  return JSON.stringify([listing.marketplace, listing.title, listing.description, listing.price, listing.nominal,
    listing.photoName, Object.keys(marketItemLabels).map(key => listing.item[key] || ""),
    Object.entries(listing.options).sort(([left], [right]) => left.localeCompare(right))]);
}

function matchesPhotoSources(before, after) {
  return before.length === after.length && before.every((photo, i) =>
    photo.url === after[i].url && photo.name === after[i].name);
}

function listingPhotos(listing) {
  return listing.photos?.length ? listing.photos : [listing];
}

function matchesSavedListing(left, right) {
  if (listingSignature(left) !== listingSignature(right)) return false;
  const first = listingPhotos(left), second = listingPhotos(right);
  return first.length === second.length && first.every((entry, i) =>
    entry.photo === second[i].photo && entry.photoName === second[i].photoName);
}

function renderPublicationControls() {
  if (typeof renderSavedPriceEditor === "function") renderSavedPriceEditor();
  if (currentView !== "posted" || !selected || !selectedMarketplace()) return;
  const signature = listingSignature(previewValues());
  const user = window.resellioAccount?.user;
  const sources = getListingPhotos();
  const saved = Boolean(user && publication.id && publication.saved === signature && matchesPhotoSources(publication.savedSources, sources));
  const guestPosted = !user && publication.guest === signature && matchesPhotoSources(publication.guestSources, sources);
  const button = byId("posted-publish");
  button.disabled = publication.busy || publication.conflict || saved || guestPosted;
  button.textContent = publication.busy ? "Saving listing…" : saved ? "Posted to account" :
    guestPosted ? "Posted as guest" : publication.id ? "Save listing changes" : "Post simulated listing";
  byId("posted-signin").hidden = Boolean(user);
  byId("posted-account").hidden = !(saved || publication.conflict);
  byId("posted-back").disabled = publication.busy;
  byId("posted-new").disabled = publication.busy;
  const status = byId("posted-status");
  status.classList.toggle("price-pending", !publication.busy && !publication.error && priceCheckPending());
  status.classList.toggle("post-success", !publication.error && (saved || guestPosted));
  status.classList.toggle("post-error", Boolean(publication.error || publication.conflict));
  if (publication.conflict) status.textContent = "This listing changed in another session. Open it from Account to review the saved version.";
  else if (publication.error) status.textContent = publication.error;
  else if (publication.busy) status.textContent = "Saving to your account.";
  else if (saved) status.textContent = "Simulated listing saved to " + user.username + ".";
  else if (guestPosted) status.textContent = "Simulated post complete for this visit. Sign in to save it to an account.";
  else if (priceCheckPending()) status.textContent = "Black Box price check in progress. Posting now uses the asking price shown.";
  else status.textContent = user ? "Posting saves this simulated listing to " + user.username + "." :
    "Guest posts last for this visit. Sign in to keep a copy.";
}

function renderPreview() {
  const listing = previewValues();
  const facts = [["Description", listing.description], ...reviewedMarketFacts()];
  for (const [id, value] of Object.entries(listing.options)) facts.push([byId(id).labels[0].firstChild.textContent.trim(), value]);
  byId("posted-price").textContent = formatUSD(listing.price);
  byId("posted-price-note").hidden = !listing.nominal;
  byId("posted-title").textContent = listing.title;
  renderListingGallery("posted");
  renderFacts(byId("posted-facts"), facts);
  showView("posted");
  renderPublicationControls();
}

marketForm.addEventListener("submit", event => {
  event.preventDefault();
  validateWording(byId("market-title"), byId("market-description"));
  if (!selectedMarketplace() || !marketForm.reportValidity()) return;
  publication.error = "";
  renderPreview();
});

document.addEventListener("resellio-price-updated", () => {
  if (currentView !== "posted" || !selected || !selectedMarketplace() || publication.busy) return;
  byId("market-price").value = byId("listing-price").value;
  byId("posted-price").textContent = formatUSD(byId("market-price").valueAsNumber);
  byId("posted-price-note").hidden = !isNominalAskingPrice();
  renderPublicationControls();
});

async function listingPhoto(source) {
  if (source.url === "./assets/headphones.webp" || source.url.startsWith("data:image/jpeg;base64,")) return source.url;
  const image = new Image();
  image.src = source.url;
  await image.decode();
  const canvas = document.createElement("canvas");
  for (const limit of [1024, 640]) {
    const scale = Math.min(1, limit / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const jpeg = canvas.toDataURL("image/jpeg", 0.82);
    if (jpeg.startsWith("data:image/jpeg;base64,") && jpeg.length <= 22 + 900 * 1024 * 4 / 3) return jpeg;
  }
  throw new Error("The item photo could not be saved. Choose a smaller photo and try again.");
}

async function encodeListingPhotos(sources, state) {
  const cache = new Map();
  const photos = [];
  for (const source of sources) {
    const photo = state.photoCache.get(source.url) || await listingPhoto(source);
    cache.set(source.url, photo);
    photos.push({ photo, photoName: source.name.trim() });
  }
  state.photoCache = cache;
  return photos;
}

async function saveListing(id, payload) {
  const response = await fetch("./api/listings" + (id ? "/" + encodeURIComponent(id) : ""), {
    method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok || !result.listing?.id) {
    const error = new Error(result.error || "The listing could not be saved.");
    error.status = response.status;
    error.code = id && response.status === 404 ? "listing_deleted" : result.code;
    throw error;
  }
  return result.listing;
}

byId("posted-publish").addEventListener("click", async () => {
  const state = publication;
  if (state.busy || byId("posted-publish").disabled) return;
  keepPostedPrice();
  const values = previewValues();
  const signature = listingSignature(values);
  const sources = getListingPhotos().map(({ url, name }) => ({ url, name }));
  const user = window.resellioAccount?.user;
  state.error = "";
  if (!user) {
    state.guest = signature;
    state.guestSources = sources;
    renderPublicationControls();
    return;
  }
  state.busy = true;
  renderPublicationControls();
  try {
    const photos = await encodeListingPhotos(sources, state);
    if (state !== publication || window.resellioAccount.user?.username !== user.username) return;
    const listing = { ...values, photo: photos[0].photo, photos };
    if (!state.id) {
      // Repeat the same creation after a lost acknowledgement, even if the user has since edited it.
      state.original ||= { username: user.username, requestId: crypto.randomUUID(), listing };
      const created = await saveListing(null, state.original);
      state.record = created;
      state.id = created.id;
      state.updatedAt = created.updatedAt;
      state.saved = listingSignature(created);
      const currentSaved = matchesSavedListing(created, listing);
      state.savedSources = currentSaved ? sources : [];
      state.conflict = !currentSaved && !matchesSavedListing(created, state.original.listing);
      state.original = null;
    }
    if (state !== publication || state.conflict || window.resellioAccount.user?.username !== user.username) return;
    if (state.saved !== signature || !matchesPhotoSources(state.savedSources, sources)) {
      const updated = await saveListing(state.id, { username: user.username, expectedUpdatedAt: state.updatedAt, listing });
      state.record = updated;
      state.saved = listingSignature(updated);
      state.savedSources = sources;
      state.updatedAt = updated.updatedAt;
    }
  } catch (error) {
    if (state !== publication) return;
    if (error.code === "listing_deleted") {
      leaveDeletedListing();
      return;
    }
    if (error.status === 400 || error.status === 413) state.original = null;
    if (error.code === "listing_conflict") state.conflict = true;
    if (error.status === 401 || error.status === 409) await window.resellioAccount.refresh();
    state.error = "Save failed. " + (error instanceof TypeError || error instanceof SyntaxError ? "Check the local connection and try again." : error.message);
  } finally {
    state.busy = false;
    if (state === publication) renderPublicationControls();
  }
});

byId("posted-signin").addEventListener("click", () => window.resellioAccount.openSignIn("studio"));
byId("posted-account").addEventListener("click", () => window.resellioAccount.openAccount());
document.addEventListener("resellio-account-change", renderPublicationControls);

function leaveDeletedListing() {
  startOver();
  if (window.location.hash === "#sell") {
    window.resellioAccount.openAccount();
    const notice = byId("account-action-status");
    notice.textContent = "This listing was deleted.";
    notice.hidden = false;
  }
}

document.addEventListener("resellio-listing-deleted", ({ detail }) => {
  if (publication.id === detail.id && window.resellioAccount?.user?.username === detail.username) {
    leaveDeletedListing();
  }
});

document.addEventListener("resellio-photos-updated", () => {
  if (!selectedMarketplace() || !selected) return;
  if (currentView === "marketplace") renderListingGallery("market");
  if (currentView === "posted") {
    renderListingGallery("posted");
    renderPublicationControls();
  }
});

document.addEventListener("resellio-open-listing", event => {
  const record = event.detail.listing;
  if (!record || !window.resellioAccount.user) return;
  clearItem();
  restoreListingPhotos(listingPhotos(record));
  renderListingGallery("market");
  restoreReviewFields(record.item);
  updateSelection();
  const item = readReviewedItem();
  previousDraft = { ...makeDraft(item), sellerName: item.name };
  draftReviewSignature = JSON.stringify(item);
  for (const [marketInput, draftInput] of sharedMarketInputs.slice(0, 2)) {
    const value = marketInput.id === "market-title" ? record.title : record.description;
    marketInput.value = draftInput.value = value;
  }
  marketChoices.querySelector('input[value="' + record.marketplace + '"]').checked = true;
  updateDestination();
  for (const [id, value] of Object.entries(record.options)) byId(id).value = value;
  renderFacts(byId("market-item"), reviewedMarketFacts());
  restorePostedPrice(item, record.price, record.nominal);
  publication.id = record.id;
  publication.record = record;
  publication.updatedAt = record.updatedAt;
  publication.savedSources = getListingPhotos().map(({ url, name }) => ({ url, name }));
  publication.saved = listingSignature(previewValues());
  updateMarketPriceNote();
  renderPreview();
});
