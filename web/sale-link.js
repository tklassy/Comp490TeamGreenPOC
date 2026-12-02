"use strict";

globalThis.canonicalSaleLink = function canonicalSaleLink(text) {
  if (typeof text !== "string" || text.length > 2048) return null;
  text = text.trim();
  // Validate a public listing address. Its completed status and amount are seller-reported.
  let url;
  try {
    if (!/^https?:\/\//i.test(text) || /[\s\\]/.test(text)) return null;
    url = new URL(text);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (url.username || url.password || url.port || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ||
      /(?:^|\.)(?:example\.(?:com|net|org)|test|example|invalid|localhost|local|internal|lan)$/.test(host)) return null;
  const path = url.pathname.replace(/\/+$/, "");
  let match;
  if (/(^|\.)ebay\.(?:com|ca|co\.uk|com\.au|de|fr|it|es)$/.test(host)) {
    match = /^\/itm\/(?:[^/]+\/)?(\d{9,15})$/i.exec(path);
    return match ? "https://www.ebay.com/itm/" + match[1] : null;
  }
  if (host === "swappa.com") {
    match = /^\/(?:en\/)?listing\/view\/(L[A-Z0-9]{8})$/i.exec(path);
    return match ? "https://swappa.com/listing/view/" + match[1].toUpperCase() : null;
  }
  if (host === "mercari.com") {
    match = /^\/(?:us\/)?item\/(m\d+)$/i.exec(path);
    return match ? "https://www.mercari.com/us/item/" + match[1].toLowerCase() + "/" : null;
  }
  if (host === "facebook.com" || host === "m.facebook.com") {
    match = /^\/marketplace\/item\/(\d+)$/.exec(path);
    return match ? "https://www.facebook.com/marketplace/item/" + match[1] + "/" : null;
  }
  // Independent auction houses use paths such as /lots/<id> and /item?id=<id>.
  const listingPath = /\/(?:listings?|items?|lots?|transactions?|detail)\/(?!search(?:\/|$))[^/]+/i.test(path) ||
    (host === "depop.com" && /^\/products\/[^/]+$/i.test(path));
  const identityParam = /^(?:id|itemid|lotid|auctionid|listingid|transactionid)$/i;
  const listingQuery = /\/(?:listings?|items?|lots?|transactions?|details?)$/i.test(path) &&
    [...url.searchParams].some(([key, value]) => identityParam.test(key) && /^[a-z0-9-]+$/i.test(value));
  if ((!listingPath && !listingQuery) || /\/(?:search|browse|categories?)(?:\/|$)/i.test(path)) return null;
  url.protocol = "https:";
  url.hostname = host;
  url.pathname = path;
  url.hash = "";
  // Keep only identity parameters. Affiliate codes and arbitrary tracking strings
  // must not make a single sold listing count twice.
  for (const key of [...url.searchParams.keys()]) {
    if (!identityParam.test(key)) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  return url.href;
};

