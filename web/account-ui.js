"use strict";

(() => {
  const routes = new Set(["home", "sell", "account", "signin", "signup", "about"]);
  const marketplaceNames = { ebay: "eBay", facebook: "Facebook Marketplace", offerup: "OfferUp" };
  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
  const localServerMessage = "Accounts are available on the local Resellio server. You can continue as a guest.";
  const passwordInput = byId("auth-password");
  const deleteDialog = byId("delete-listing-dialog");
  const shortPasswordMessage = "Password must be 8 characters or more.";
  let user = null;
  let sessionState = "loading";
  let currentRoute = "";
  let identityRead = 0;
  let listingRead = 0;
  let listingOpen = 0;
  let pendingRefresh = null;
  let submitting = false;
  let loggingOut = false;
  let accountChannel;
  let removal = null;

  function message(element, text) {
    element.textContent = text;
    element.hidden = !text;
  }

  async function api(path, body, signal) {
    const options = { credentials: "same-origin", cache: "no-store", signal };
    if (body !== undefined) {
      options.method = "POST";
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify(body);
    }
    let response;
    try { response = await fetch("./api/" + path, options); }
    catch { throw new Error(localServerMessage); }
    if (!response.headers.get("Content-Type")?.includes("application/json")) throw new Error(localServerMessage);
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(typeof result.error === "string" ? result.error : "The request could not be completed.");
      error.status = response.status;
      throw error;
    }
    return result;
  }

  function applyUser(next, adoptGuest = false) {
    if (next !== null && (typeof next?.username !== "string" || !next.username)) throw new Error("The server returned an invalid account.");
    const previous = user?.username ?? null;
    const changed = (next?.username ?? null) !== previous;
    if (changed && (previous || (sessionState !== "loading" && !adoptGuest))) {
      startOver();
    }
    user = next;
    sessionState = "ready";
    if (changed) {
      listingRead++;
      listingOpen++;
      closeDelete(false);
      byId("account-action-status").textContent = "";
      byId("saved-listings").replaceChildren();
      byId("auth-form").reset();
      document.dispatchEvent(new CustomEvent("resellio-account-change", { detail: { user } }));
    }
    updateAccountControls();
  }

  function updateAccountControls() {
    byId("home-guest-actions").hidden = Boolean(user);
    byId("home-user-actions").hidden = !user;
    byId("home-user").textContent = user ? "Signed in as " + user.username + "." : "";
    byId("account-owner").textContent = user ? "Signed in as " + user.username + "." : "";
    byId("account-logout").hidden = !user;
    byId("account-signin").hidden = Boolean(user) || sessionState === "loading";
    byId("account-content").hidden = !user;
    if (!user) {
      const note = sessionState === "loading" ? "Checking your account…" : sessionState === "offline" ? localServerMessage : "";
      message(byId("account-status"), note);
      byId("account-empty").hidden = true;
    }
    if (currentRoute === "signin" || currentRoute === "signup") {
      if (sessionState === "offline") message(byId("auth-error"), localServerMessage);
      else if (byId("auth-error").textContent === localServerMessage) message(byId("auth-error"), "");
    }
  }

  function refresh() {
    if (pendingRefresh) return pendingRefresh;
    const seq = ++identityRead;
    pendingRefresh = (async () => {
      try {
        const result = await api("auth/me");
        if (seq !== identityRead) return;
        applyUser(result.user);
        if (user && (currentRoute === "signin" || currentRoute === "signup")) {
          navigate(history.state?.returnTo === "studio" ? "sell" : "account", undefined, true);
        }
        if (user && currentRoute === "account") loadSaved();
      } catch {
        if (seq !== identityRead) return;
        sessionState = "offline";
        updateAccountControls();
        if (currentRoute === "account" && user) {
          closeDelete(false);
          listingRead++;
          byId("saved-listings").replaceChildren();
          byId("account-empty").hidden = true;
          message(byId("account-status"), "Your saved listings could not be loaded. Reopen Account to try again.");
        }
      } finally {
        if (seq === identityRead) pendingRefresh = null;
      }
    })();
    return pendingRefresh;
  }

  function closeDelete(restoreFocus = true) {
    if (!removal) return;
    const { id } = removal;
    removal = null;
    deleteDialog.close();
    byId("delete-listing-name").textContent = "";
    byId("delete-listing-confirm").disabled = false;
    byId("delete-listing-cancel").disabled = false;
    byId("delete-listing-status").textContent = "";
    if (restoreFocus && currentRoute === "account" && user) {
      (byId("delete-saved-" + id) || byId("saved-listings-title")).focus();
    }
  }

  function askDelete(listing, username) {
    if (removal || currentRoute !== "account" || username !== user?.username) return;
    listingOpen++;
    removal = { id: listing.id, username, updatedAt: listing.updatedAt, sending: false };
    byId("delete-listing-name").textContent = listing.title;
    byId("account-action-status").textContent = "";
    deleteDialog.showModal();
    byId("delete-listing-cancel").focus();
  }

  function acknowledgeDeletion(id, username) {
    if (username !== user?.username) return;
    listingOpen++;
    const entry = byId("delete-saved-" + id)?.closest("li");
    const focusMoved = removal?.id === id || Boolean(entry?.contains(document.activeElement));
    const next = entry?.nextElementSibling || entry?.previousElementSibling;
    if (removal?.id === id) closeDelete(false);
    if (entry) {
      listingRead++;
      entry.remove();
      byId("account-empty").hidden = Boolean(byId("saved-listings").children.length);
      message(byId("account-status"), "");
    } else if (currentRoute === "account") {
      loadSaved();
    }
    document.dispatchEvent(new CustomEvent("resellio-listing-deleted", { detail: { id, username } }));
    if (currentRoute === "account") {
      byId("account-action-status").textContent = "Listing deleted.";
      if (focusMoved) (next?.querySelector("[data-open-listing]") || byId("saved-listings-title")).focus();
    }
  }

  byId("delete-listing-cancel").addEventListener("click", () => closeDelete());
  deleteDialog.addEventListener("cancel", event => {
    event.preventDefault();
    if (!removal?.sending) closeDelete();
  });
  byId("delete-listing-confirm").addEventListener("click", async () => {
    const target = removal;
    if (!target || target.sending || target.username !== user?.username || currentRoute !== "account") return;
    target.sending = true;
    byId("delete-listing-confirm").disabled = true;
    byId("delete-listing-cancel").disabled = true;
    byId("delete-listing-status").textContent = "Deleting listing…";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const result = await api("listings/" + encodeURIComponent(target.id) + "/delete",
        { username: target.username, expectedUpdatedAt: target.updatedAt }, controller.signal);
      if (result.deleted !== true || result.id !== target.id) throw new Error();
      accountChannel?.postMessage({ type: "listing-deleted", id: target.id, username: target.username });
      acknowledgeDeletion(target.id, target.username);
    } catch (error) {
      if (removal !== target || currentRoute !== "account" || user?.username !== target.username) return;
      if (error.status === 401) {
        applyUser(null);
      } else if (error.status === 404 || error.status === 409) {
        closeDelete();
        byId("account-action-status").textContent = error.message;
        refresh();
      } else {
        target.sending = false;
        byId("delete-listing-confirm").disabled = false;
        byId("delete-listing-cancel").disabled = false;
        byId("delete-listing-status").textContent = "Resellio could not confirm deletion. Try again or cancel and reopen Account to check the listing.";
        byId("delete-listing-cancel").focus();
      }
    } finally {
      clearTimeout(timer);
    }
  });

  function savedCard(listing) {
    const entry = document.createElement("li");
    const card = document.createElement("button");
    card.type = "button";
    card.className = "listing-card";
    card.dataset.openListing = listing.id;
    card.setAttribute("aria-label", "View listing: " + listing.title);
    if (listing.photo === "./assets/headphones.webp" || /^data:image\/jpeg;base64,/.test(listing.photo)) {
      const image = document.createElement("img");
      image.alt = "";
      image.loading = "lazy";
      image.src = listing.photo;
      card.append(image);
    }
    const body = document.createElement("span");
    body.className = "listing-card-body";
    const title = document.createElement("span");
    title.className = "listing-card-title";
    title.textContent = listing.title;
    const price = document.createElement("strong");
    price.id = "listing-price-" + listing.id;
    price.textContent = formatUSD(listing.price);
    const meta = document.createElement("span");
    meta.id = "listing-info-" + listing.id;
    meta.className = "listing-card-meta";
    card.setAttribute("aria-describedby", price.id + " " + meta.id);
    const updated = new Date(listing.updatedAt);
    meta.textContent = [marketplaceNames[listing.marketplace], Number.isFinite(updated.getTime()) && ("Updated " + dateFormat.format(updated))].filter(Boolean).join(" · ");
    const action = document.createElement("span");
    action.className = "listing-card-action";
    action.textContent = "View listing";
    const owner = user.username;
    card.addEventListener("click", async () => {
      if (owner !== user?.username || currentRoute !== "account") return;
      const seq = ++listingOpen;
      card.disabled = true;
      try {
        const saved = await api("listings/" + encodeURIComponent(listing.id));
        if (seq !== listingOpen || owner !== user?.username || currentRoute !== "account") return;
        if (saved.listing?.id !== listing.id) throw new Error("This saved listing could not be opened.");
        navigate("sell");
        document.dispatchEvent(new CustomEvent("resellio-open-listing", { detail: { listing: saved.listing } }));
      } catch (error) {
        if (seq !== listingOpen || owner !== user?.username || currentRoute !== "account") return;
        if (error.status === 401) applyUser(null);
        else message(byId("account-status"), error.message);
      } finally {
        card.disabled = false;
      }
    });
    body.append(title, price, meta, action);
    card.append(body);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.id = "delete-saved-" + listing.id;
    remove.className = "text-button saved-delete";
    remove.dataset.deleteListing = listing.id;
    remove.textContent = "Delete";
    remove.setAttribute("aria-label", "Delete listing: " + listing.title);
    remove.setAttribute("aria-haspopup", "dialog");
    remove.addEventListener("click", () => askDelete(listing, owner));
    entry.append(card, remove);
    return entry;
  }

  async function loadSaved() {
    const seq = ++listingRead;
    const owner = user.username;
    const list = byId("saved-listings");
    byId("account-empty").hidden = true;
    message(byId("account-status"), "Loading saved listings…");
    try {
      const { listings, username } = await api("listings?summary=1");
      if (seq !== listingRead || currentRoute !== "account" || owner !== user?.username) return;
      if (username !== owner) {
        if (typeof username !== "string") throw new Error("The server could not verify the listing owner.");
        refresh();
        return;
      }
      if (!Array.isArray(listings)) throw new Error("The server returned an invalid listing history.");
      const focused = document.activeElement;
      const previousFocus = list.contains(focused) ? (focused.dataset.openListing || focused.dataset.deleteListing) : null;
      list.replaceChildren(...listings.map(savedCard));
      byId("account-empty").hidden = Boolean(listings.length);
      message(byId("account-status"), "");
      if (removal && !removal.sending) {
        const updated = listings.find(listing => listing.id === removal.id);
        if (!updated || updated.updatedAt !== removal.updatedAt) {
          closeDelete();
          byId("account-action-status").textContent = updated ? "This listing changed. Review it before deleting." : "This listing is no longer in your account.";
        }
      } else if (previousFocus) {
        const remove = byId("delete-saved-" + previousFocus);
        const nextFocus = focused.dataset.openListing ? remove?.previousElementSibling : remove;
        (nextFocus || byId("saved-listings-title")).focus({ preventScroll: true });
      }
    } catch (error) {
      if (seq !== listingRead || currentRoute !== "account" || owner !== user?.username) return;
      if (error.status === 401) applyUser(null);
      else {
        closeDelete(false);
        list.replaceChildren();
        message(byId("account-status"), error.message);
      }
    }
  }

  function setAuthMode(signup) {
    const title = signup ? "Create account" : "Sign in";
    byId("auth-title").textContent = title;
    byId("auth-intro").textContent = signup ? "Create a local Resellio account to save and edit your listings."
      : history.state?.returnTo === "studio" ? "Sign in to save your listing or continue as a guest."
      : "Sign in to view and edit listings saved to this Resellio server.";
    byId("auth-submit").textContent = title;
    byId("auth-switch").textContent = signup ? "Sign in to an existing account" : "Create an account";
    byId("auth-switch").href = signup ? "#signin" : "#signup";
    passwordInput.value = "";
    passwordInput.autocomplete = signup ? "new-password" : "current-password";
    passwordInput.setCustomValidity("");
    passwordInput.removeAttribute("aria-invalid");
    if (signup) passwordInput.minLength = 8;
    else passwordInput.removeAttribute("minlength");
    const name = byId("auth-username");
    if (signup) name.pattern = "[a-zA-Z0-9][a-zA-Z0-9._\\-]{2,31}";
    else name.removeAttribute("pattern");
    byId("auth-password-hint").hidden = !signup;
    byId("auth-username-hint").hidden = !signup;
    message(byId("auth-error"), sessionState === "offline" ? localServerMessage : "");
  }

  function renderRoute(focus = true) {
    const requested = location.hash.slice(1) || "home";
    const route = routes.has(requested) ? requested : "home";
    const auth = route === "signin" || route === "signup";
    if (auth && user) { navigate("account", undefined, true); return; }
    const page = auth ? "auth" : route === "sell" ? "studio" : route;
    const changed = currentRoute !== route;
    currentRoute = route;
    for (const name of ["home", "auth", "account", "studio", "about"]) byId(name + "-page").hidden = name !== page;
    for (const [id, active] of [["brand-home", page === "home"], ["nav-sell", page === "studio"], ["nav-account", page === "account" || auth], ["nav-about", page === "about"]]) {
      if (active) byId(id).setAttribute("aria-current", "page");
      else byId(id).removeAttribute("aria-current");
    }
    if (auth && changed) setAuthMode(route === "signup");
    if (!auth) byId("auth-password").value = "";
    if (page !== "account") {
      listingRead++;
      listingOpen++;
      closeDelete(false);
      byId("account-action-status").textContent = "";
      byId("saved-listings").replaceChildren();
    }
    updateAccountControls();
    if (page === "account") refresh();
    const heading = byId(page === "studio" ? "panel-title" : page + "-title");
    document.title = (page === "studio" ? "Listing studio" : heading.textContent) + " · Resellio";
    if (focus && changed) {
      heading.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }

  function navigate(route, returnTo, replace = false) {
    if (returnTo === undefined && (currentRoute === "signin" || currentRoute === "signup")) returnTo = history.state?.returnTo;
    const next = "#" + route;
    if (location.hash !== next) history[replace ? "replaceState" : "pushState"]({ returnTo }, "", next);
    renderRoute();
  }

  document.addEventListener("click", event => {
    const anchor = event.target.closest("a[href^='#']");
    if (!anchor || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const route = anchor.hash.slice(1);
    if (!routes.has(route)) return;
    event.preventDefault();
    const returnTo = anchor.dataset.returnTo;
    navigate(returnTo === "studio" && sessionState === "offline" ? "sell" : route, returnTo);
  });
  window.addEventListener("hashchange", () => renderRoute());

  function checkPassword(showError) {
    const tooShort = currentRoute === "signup" && Array.from(passwordInput.value).length < 8;
    passwordInput.setCustomValidity(tooShort ? shortPasswordMessage : "");
    if (tooShort && showError) {
      passwordInput.setAttribute("aria-invalid", "true");
      message(byId("auth-error"), shortPasswordMessage);
    } else if (!tooShort) {
      passwordInput.removeAttribute("aria-invalid");
      if (byId("auth-error").textContent === shortPasswordMessage) message(byId("auth-error"), "");
    }
  }
  passwordInput.addEventListener("input", () => checkPassword(false));
  passwordInput.addEventListener("invalid", () => checkPassword(true));

  byId("auth-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (submitting) return;
    const route = currentRoute;
    const form = event.currentTarget;
    byId("auth-username").value = byId("auth-username").value.trim();
    checkPassword(false);
    if (!form.reportValidity()) return;
    submitting = true;
    byId("auth-submit").disabled = true;
    message(byId("auth-error"), "");
    try {
      const result = await api(route === "signup" ? "auth/signup" : "auth/login", {
        username: byId("auth-username").value,
        password: byId("auth-password").value
      });
      identityRead++;
      pendingRefresh = null;
      applyUser(result.user, true);
      accountChannel?.postMessage("changed");
      if (currentRoute === route) navigate(history.state?.returnTo === "studio" ? "sell" : "account", undefined, true);
    } catch (error) {
      if (route === currentRoute) message(byId("auth-error"), error.message);
    } finally {
      submitting = false;
      byId("auth-submit").disabled = false;
    }
  });

  byId("account-logout").addEventListener("click", async () => {
    if (loggingOut) return;
    loggingOut = true;
    byId("account-logout").disabled = true;
    try {
      await api("auth/logout", {});
      identityRead++;
      pendingRefresh = null;
      applyUser(null);
      accountChannel?.postMessage("changed");
      navigate("home", undefined, true);
    } catch (error) {
      message(byId("account-status"), error.message);
    } finally {
      loggingOut = false;
      byId("account-logout").disabled = false;
    }
  });

  if ("BroadcastChannel" in window) {
    try {
      accountChannel = new BroadcastChannel("resellio-local-account");
      accountChannel.onmessage = ({ data }) => {
        if (data?.type === "listing-deleted") {
          if (typeof data.id === "string") acknowledgeDeletion(data.id, data.username);
          return;
        }
        identityRead++;
        pendingRefresh = null;
        refresh();
      };
    } catch { /* Guest mode also works when browser storage is disabled. */ }
  }
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  window.resellioAccount = {
    get user() { return user ? { username: user.username } : null; },
    openStudio: () => navigate("sell"),
    openAccount: () => navigate("account"),
    openSignIn: returnTo => navigate("signin", returnTo),
    refresh
  };
  renderRoute(false);
  refresh();
})();
