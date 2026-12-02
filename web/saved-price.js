"use strict";

function savedPriceCents(value) {
  const raw = String(value ?? "").trim();
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(raw)) return null;
  const [whole, fraction = ""] = raw.split(".");
  const cents = Number(whole || 0) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents <= 9_999_999_999 ? cents : null;
}

function adjustedSavedPrice(cents, percent) {
  if (!Number.isSafeInteger(cents) || cents < 0 || ![-30, -15, 15].includes(percent)) return null;
  const next = Math.round(cents * (100 + percent) / 100);
  return next <= 9_999_999_999 ? next : null;
}

const savedPricePresets = [...byId("saved-price-controls").querySelectorAll("[data-saved-adjust]")];

function renderSavedPriceEditor() {
  const state = publication;
  const field = byId("market-price");
  const available = Boolean(state.id && state.record && window.resellioAccount?.user);
  byId("saved-price-controls").hidden = !available;
  byId("saved-price-actions").hidden = !available;
  byId("posted-price-edit").hidden = !available;
  byId("posted-price-edit").disabled = state.busy || state.conflict;
  byId("market-price-field").classList.toggle("saved-price-editor", available);
  byId("market-price-label").textContent = available ? "New asking price (USD)" : "Asking price (USD)";
  field.readOnly = available && (state.busy || state.conflict);
  if (!available) return;

  const base = savedPriceCents(state.record.price);
  const next = savedPriceCents(field.value);
  byId("saved-price-current").textContent = formatUSD(state.record.price);
  for (const button of savedPricePresets) {
    const percent = Number(button.dataset.savedAdjust);
    button.disabled = state.busy || state.conflict || adjustedSavedPrice(base, percent) === null;
    button.setAttribute("aria-pressed", String(percent === state.pricePreset));
  }
  byId("saved-price-save").disabled = state.busy || state.conflict || next === null ||
    (next === base && !state.record.nominal);
  byId("saved-price-reopen").hidden = !state.conflict;
  const status = byId("saved-price-status");
  const message = state.conflict ? "Another session changed this listing. Reopen it to review the current price." :
    next === null && (field.value || field.validity?.badInput) ? "Enter a USD amount from 0 to 99,999,999.99 with up to two decimal places." :
      state.priceMessage || "";
  if (status.textContent !== message) status.textContent = message;
}

async function saveNewAskingPrice() {
  const state = publication;
  const user = window.resellioAccount?.user;
  const field = byId("market-price");
  const next = savedPriceCents(field.value);
  if (!user || !state.record || state.busy || state.conflict || next === null || !field.reportValidity()) return;
  if (next === savedPriceCents(state.record.price) && !state.record.nominal) return;

  // Use the last acknowledged payload. A price-only save must preserve its original
  // photos and wording, including when the editor has other unsaved changes.
  const { id, createdAt, updatedAt, ...stored } = state.record;
  const amount = next / 100;
  state.busy = true;
  state.error = "";
  state.priceMessage = "Saving the new asking price.";
  renderPublicationControls();
  try {
    const updated = await saveListing(id, {
      username: user.username, expectedUpdatedAt: updatedAt, listing: { ...stored, price: amount, nominal: false }
    });
    if (publication !== state || window.resellioAccount.user?.username !== user.username) return;
    state.record = updated;
    state.updatedAt = updated.updatedAt;
    state.saved = listingSignature(updated);
    state.pricePreset = null;
    field.value = amount.toFixed(2);
    // Also confirm a seller-chosen $1 when the original amount was a placeholder.
    field.dispatchEvent(new Event("input", { bubbles: true }));
    state.priceMessage = "New asking price saved at " + formatUSD(amount) + ".";
    if (window.location.hash === "#account") window.resellioAccount.refresh();
  } catch (error) {
    if (publication !== state) return;
    if (error.code === "listing_deleted") {
      leaveDeletedListing();
      return;
    }
    state.conflict = error.code === "listing_conflict";
    state.priceMessage = error instanceof TypeError || error instanceof SyntaxError
      ? "The connection was interrupted. Try saving this price again." : error.message;
    if (error.status === 401 || error.status === 409) await window.resellioAccount.refresh();
  } finally {
    state.busy = false;
    if (publication === state) renderPublicationControls();
  }
}

byId("market-price").addEventListener("input", () => {
  if (!publication.record) return;
  publication.pricePreset = null;
  publication.priceMessage = "";
  renderSavedPriceEditor();
});

for (const button of savedPricePresets) {
  button.addEventListener("click", () => {
    if (button.disabled || !publication.record) return;
    const percent = Number(button.dataset.savedAdjust);
    const next = adjustedSavedPrice(savedPriceCents(publication.record.price), percent);
    if (next === null) return;
    const field = byId("market-price");
    field.value = (next / 100).toFixed(2);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    publication.pricePreset = percent;
    publication.priceMessage = "New asking price " + formatUSD(next / 100) + ".";
    renderSavedPriceEditor();
  });
}

byId("market-price").addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.isComposing && publication.record) {
    event.preventDefault();
    saveNewAskingPrice();
  }
});
byId("saved-price-save").addEventListener("click", saveNewAskingPrice);
byId("posted-price-edit").addEventListener("click", () => {
  if (byId("posted-price-edit").disabled || !publication.record) return;
  showView("marketplace");
  renderSavedPriceEditor();
  byId("market-price").focus();
});
