"use strict";

// Delivery instructions preserve the comparison group. Other new seller information needs a fresh review.
globalThis.notesAffectEstimate = function notesAffectEstimate(text) {
  if (typeof text !== "string" || !text.trim()) return false;
  const notes = text.trim().replace(/pick[- ]up/gi, "pickup").replace(/[’']/g, "'");
  const clauses = notes.replace(/,\s*(?=[A-Z]{2}\b)/g, " ")
    .split(/[.,;!\n]+|\s+(?:and|or)\s+/i).map(clause => clause.trim()).filter(Boolean);
  const pickup = /^(?:(?:local|porch|curbside|in person) )?pickup(?: only| available| preferred| by appointment)?$/i;
  const shipping = /^(?:no shipping|(?:i can|i will|will|can) ship|(?:domestic |local )?(?:shipping|delivery)(?: only| available| upon request| by request| at (?:the )?buyer'?s (?:cost|expense))?)$/i;
  const location = /^(?:(?:(?:local|porch|curbside) )?pickup|(?:i can )?meet|located|based|ships?|shipping) (?:in|at|near|from|to) (.+)$/i;
  return !clauses.length || clauses.some(clause => {
    if (pickup.test(clause) || shipping.test(clause)) return false;
    const place = location.exec(clause)?.[1];
    if (!place || /\b(?:condition|packaging|box|case|parts|pieces|broken|damaged|wear|repair|discount|bundle|extras|controller|charger|included|missing|only if|with|without)\b/i.test(place)) return true;
    // Accept a short place name or postal code, not an open-ended sentence after "pickup in".
    return !/^(?:[A-Z][a-zA-Z'-]*(?:\s+[A-Z][a-zA-Z'-]*){0,4}(?:\s+\d{5})?|[a-z]{2,24}|\d{5}(?:-\d{4})?)$/.test(place);
  });
};

// Completed-sale quotes and initial estimates have separate sources.
(() => {
  const dayMs = 86400000;
  const lookbackDays = 180;
  const profiles = [
    { id: "xbox-series-s-512gb", model: "series s 512gb", color: "white", label: "White Xbox Series S 512 GB" },
    { id: "xbox-series-s-1tb", model: "series s 1tb", color: "black", label: "Black Xbox Series S 1 TB" },
    { id: "xbox-series-x-1tb-disc", model: "series x 1tb disc", color: "black", label: "Black Xbox Series X 1 TB disc edition" },
    { id: "sony-wh-1000xm4", model: "wh1000xm4", label: "Sony WH-1000XM4" },
    { id: "sony-wh-1000xm5", model: "wh1000xm5", label: "Sony WH-1000XM5" }
  ];

  function words(value) {
    return typeof value === "string" ? value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() : "";
  }

  function modelWords(value) {
    return words(value).replace(/^(?:sony |microsoft )/, "").replace(/^xbox(?: |$)/, "")
      .replace(/(\d)\s+(gb|tb)\b/g, "$1$2").replace(/ disc edition$/, " disc");
  }

  function impaired(description) {
    return /\b(broken|damaged|damage|cracked|cracks?|faulty|untested|not tested|never tested|not working|nonfunctional|inoperative|for parts|parts only|as is|missing|repairs?|drift|no power|waterlogged|intermittent|heavy wear|deep scratches|poor condition|no sound|dead pixels?|unresponsive)\b/.test(description)
      || /\b(?:does not|doesn t|will not|won t|cannot|can t|fails? to|unable to) (?:work|function|power|turn on|boot|start|charge|hold (?:a )?charge|pair|connect|sync|read)\b/.test(description)
      || /\b(?:earcup|ear cup|channel|speaker) (?:is )?silent\b/.test(description);
  }

  function namedAccessory(item) {
    const primary = words(item.name || item.title || item.category || item.model)
      .split(/\b(?:comes with|with|plus|including|includes)\b/)[0].trim();
    return primary.match(/\b(case|cover|shell|skin|strap|earpads?|ear pads?|cable|charger|dock|stand|mount)(?: only)?(?:$| (?:for|fits|compatible)\b)/)?.[1];
  }

  function catalogMatch(item) {
    if (namedAccessory(item)) return null;
    const category = words(item.category), color = words(item.color), brand = words(item.brand);
    const model = modelWords(item.model);
    const profile = profiles.find(p => p.model === (p.color ? model : model.replace(/ /g, "")));
    if (!profile) return null;
    const xbox = Boolean(profile.color);
    if (xbox) {
      if (!["microsoft", "microsoft xbox", "xbox"].includes(brand)) return null;
      if (!/^(?:(?:home |video |gaming |game |xbox )*console|video game system)$/.test(category)) return null;
      const colors = profile.color === "white" ? ["white", "robot white", "white with black vent"] : ["black", "carbon black", "matte black"];
      if (!colors.includes(color)) return null;
    } else if (brand !== "sony" || !/^(?:(?:over ear|wireless|bluetooth|noise canceling|noise cancelling|anc|stereo) )*headphones?$/.test(category)) {
      return null;
    }

    const condition = words(item.condition), notes = words(item.notes);
    const details = [condition, words(item.visibleDetails), notes, words(item.included), words(item.name), words(item.title)].join(" ")
      .replace(/\b(?:no|without) (?:visible |obvious )?(?:damage|cracks?|missing parts|stick drift)\b|\bnot (?:broken|cracked|damaged)\b/g, "");
    if (impaired(details) || /\b(sealed|unopened|refurbished|brand new|poor|fair|special edition|limited edition|collectors edition|project scorpio)\b/.test(details)) return null;
    if (/^new\b/.test(condition)) return null;
    if (xbox) {
      const otherCapacity = profile.model.includes("512gb") ? /\b(?:1\s*tb|2\s*tb)\b/ : /\b(?:512\s*gb|2\s*tb)\b/;
      if (otherCapacity.test(details)) return null;
      if (profile.model.includes("disc") && /\b(digital edition|all digital|disc less|discless|no disc drive)\b/.test(details)) return null;
      const otherSeries = profile.model.startsWith("series s") ? /\bseries x\b/ : /\bseries s\b/;
      if (otherSeries.test(details)) return null;
    } else {
      const otherModels = details.match(/\bw[fh]\s*1000\s*xm\d+\b/g) || [];
      if (otherModels.some(value => value.replace(/ /g, "") !== model.replace(/ /g, ""))) return null;
    }
    const grade = /\b(mint|pristine|like new)\b/.test(condition) ? "mint"
      : /\b(good|excellent|great)\b/.test(condition) ? "good"
      : /\bused\b/.test(condition) ? "used" : "";
    if (!grade || (xbox && grade === "used")) return null;

    const pack = words(item.included || item.accessories);
    const needed = xbox ? "controller" : "case";
    const nouns = pack.split(" ");
    if (nouns.filter(noun => noun === needed).length !== 1) return null;
    if (/\b(no|without|not|sold separately|two|pair of controllers|extra|elite|third party|games?|headset|bundle|lot)\b/.test(pack)) return null;
    if (/\b(bundle|lot|extra controllers?|two controllers|multiple controllers|extra games?|comes with|includes|sold with|games? included)\b/.test(notes)) return null;
    const common = "a an the and with one 1 its includes included original standard oem power cords cord cables cable box retail packaging usb c charging";
    const allowed = new Set((common + (xbox ? " xbox microsoft wireless controller hdmi console" : " headphones carrying travel hard carry case aux audio adapter airplane")).split(" "));
    if (!nouns.every(noun => allowed.has(noun))) return null;
    return { profile, condition: xbox ? grade : "used", pack: xbox ? "with-controller" : "with-case" };
  }

  function saleLink(value) {
    const canonical = globalThis.canonicalSaleLink(value);
    if (!canonical) return null;
    const url = new URL(canonical);
    const host = url.hostname.replace(/^www\./, "");
    const path = url.pathname.replace(/\/+$/, "");
    let id = host + path;
    // In /lot?id=123 the query identifies the sale. On /lot/123 it is redundant.
    if (/\/(?:listings?|items?|lots?|transactions?|details?)$/i.test(path)) {
      const identity = [...url.searchParams].filter(([key]) => /^(?:id|itemid|lotid|listingid|transactionid)$/i.test(key));
      id += "?" + identity.map(([key, val]) => key.toLowerCase() + "=" + val).sort().join("&");
    }
    return { id, url: canonical, host };
  }

  // A seller or search may explicitly match a known sale when the form omitted a detail.
  // Fill only omissions, then apply the same incompatibility checks as the catalog lookup.
  function compatibleKnownSale(item, known) {
    const profile = profiles.find(p => p.id === known.productId);
    if (!profile) return false;
    const specified = modelWords(item.model);
    if (specified && !(profile.model === specified.replace(/ /g, "") || profile.model === specified
      || profile.model.startsWith(specified + " "))) return false;
    const xbox = Boolean(profile.color);
    const comparison = { ...item, model: profile.model, brand: item.brand || (xbox ? "Microsoft" : "Sony"),
      color: item.color || profile.color, included: item.included || item.accessories || (xbox ? "one controller" : "carrying case") };
    if (!words(item.category) || ["electronics", "item"].includes(words(item.category))) comparison.category = xbox ? "Game console" : "Headphones";
    if (!words(item.condition) || words(item.condition) === "used") comparison.condition = known.condition;
    const match = catalogMatch(comparison);
    return match?.profile.id === known.productId && match.condition === known.condition && match.pack === known.package;
  }

  function utcDay(input) {
    if (typeof input !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input)) return NaN;
    const millis = Date.parse(input + "T00:00:00Z");
    return Number.isFinite(millis) && new Date(millis).toISOString().slice(0, 10) === input ? millis / dayMs : NaN;
  }

  function accepted(sale, kind, today, maxAge = lookbackDays) {
    if (!sale || typeof sale !== "object") return null;
    const link = saleLink(sale.url);
    const price = sale.price;
    if (!link || typeof price !== "number" || !Number.isFinite(price) || price <= 0 || price > 1000000
        || Math.abs(price * 100 - Math.round(price * 100)) > 0.00001 || (sale.currency && sale.currency !== "USD")) return null;
    const age = today - utcDay(sale.soldOn);
    if (!Number.isFinite(age) || age < 0 || age > maxAge) return null;
    if (sale.status && !["sold", "closed sale", "completed sale", "winning bid"].includes(words(sale.status))) return null;
    if (sale.bestOfferAccepted || sale.sold === false || sale.verified === false || sale.priceConfirmed === false) return null;
    if (kind === "verified" && !((link.host === "swappa.com" && words(sale.source) === "swappa")
      || (link.host === "ebay.com" && words(sale.source).startsWith("ebay")))) return null;
    const title = typeof sale.title === "string" ? sale.title.trim() : "";
    if (kind !== "seller" && (!title || !sale.source)) return null;
    const label = title || (typeof sale.label === "string" && sale.label.trim()) || "Seller-confirmed sale on " + link.host;
    if (/\b(best offer accepted|counteroffer|counter offer|asking price|unsold|listing ended without a sale|reserve not met|not sold)\b/.test(words(label))) return null;
    return { id: link.id, label, title: label, price, url: link.url, soldOn: sale.soldOn || "",
      source: String(sale.source || link.host), kind };
  }

  function quantile(sorted, proportion) {
    const pos = (sorted.length - 1) * proportion, low = Math.floor(pos);
    return sorted[low] + (sorted[Math.ceil(pos)] - sorted[low]) * (pos - low);
  }

  function calendarDay(asOf) {
    const date = new Date(asOf);
    return typeof asOf === "string" && /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? utcDay(asOf)
      : Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / dayMs;
  }

  function matchingSales(item, records, sellerPrices, searchedSales, today) {
    if (!Number.isFinite(today) || !item) return [];
    if (![item.category, item.model, item.name, item.title].some(value => words(value))) {
      item = itemForPricing(item);
      if (!hasProductName(item.category) && !hasProductName(item.model)) return [];
    }
    const match = catalogMatch(item);
    const sales = new Map(), knownSales = new Map();
    for (const record of Array.isArray(records) ? records : []) {
      const link = saleLink(record?.url);
      if (!link) continue;
      knownSales.set(link.id, record);
      if (!match || record.productId !== match.profile.id || record.condition !== match.condition || record.package !== match.pack) continue;
      const sale = accepted(record, "verified", today);
      if (sale) sales.set(sale.id, sale);
    }
    for (const [kind, entries] of [["searched", searchedSales], ["seller", sellerPrices]]) {
      for (const entry of Array.isArray(entries) ? entries : []) {
        const sale = accepted(entry, kind, today);
        if (!sale || sales.has(sale.id)) continue;
        const known = knownSales.get(sale.id);
        if (known && (known.price !== sale.price || known.soldOn !== sale.soldOn || !compatibleKnownSale(item, known))) continue;
        sales.set(sale.id, sale);
      }
    }
    return [...sales.values()].sort((a, b) => a.price - b.price);
  }

  globalThis.pricingFor = function pricingFor(item, records = [], sellerPrices = [], asOf = new Date(), searchedSales = []) {
    const candidates = matchingSales(item, records, sellerPrices, searchedSales, calendarDay(asOf));
    if (candidates.length < 3) return null;
    const prices = candidates.map(sale => sale.price);
    const median = quantile(prices, 0.5);
    if (prices.length % 2 === 0) {
      const mid = prices.length / 2, left = prices[mid - 1], right = prices[mid];
      const groupWidth = Math.max(left - prices[0], prices.at(-1) - right);
      if (right > left * 1.5 && right - left > 3 * groupWidth) return null;
    }
    const deviations = prices.map(price => Math.abs(price - median)).sort((a, b) => a - b);
    // A relative floor tolerates normal variation when several prices tie. The ratio cap
    // catches extremes even in tiny samples. Abstain if three consistent sales do not survive.
    const tolerance = Math.max(median * 0.35, 3 * quantile(deviations, 0.5));
    const comparables = candidates.filter(sale => Math.abs(sale.price - median) <= tolerance
      && sale.price >= median / 2 && sale.price <= median * 2);
    if (comparables.length < 3 || comparables.length <= candidates.length / 2) return null;
    const cents = comparables.map(sale => Math.round(sale.price * 100));
    const dollars = q => Math.round(quantile(cents, q)) / 100;
    const kinds = new Set(comparables.map(sale => sale.kind));
    const source = kinds.size === 1 ? comparables[0].kind : "mixed";
    const origin = { verified: "documented sales", seller: "seller-confirmed sales", searched: "researched sales", mixed: "matching sales from multiple evidence sources" }[source];
    return {
      source, currency: "USD", basis: comparables.length + " distinct " + origin + " within 180 days.",
      quick: dollars(0.25), price: dollars(0.5), maximum: dollars(0.75), low: cents[0] / 100, high: cents[cents.length - 1] / 100, comparables
    };
  };

  // These are rejection limits for photo estimates, never prices assigned from a category.
  // [reference family, category expression, minimum, ceiling without model, ceiling with model]
  const estimateClasses = [
    ["headphones", /^(?:(?:wireless|wired|bluetooth|over ear|on ear|stereo|noise canceling|noise cancelling|anc) )*headphones?$/, 2, 120, 550],
    ["controller", /^(?:(?:video game|game|gaming|pc|xbox|playstation|nintendo|wireless|wired|usb) )*(?:controller|gamepad)$/, 3, 85, 230],
    ["console", /^(?:(?:video game|gaming|game|home|handheld|xbox|playstation|nintendo) )*(?:console|video game system)$/, 15, 400, 800],
    ["drill", /^(?:(?:cordless|corded|power|electric|compact|hand|impact) )*(?:drill|drill driver|impact driver)$/, 5, 140, 350],
    ["mug", /^(?:(?:ceramic|coffee|tea|drinking) )*(?:cup|mug)$/, 0.5, 30, 65],
    ["keyboard", /^(?:(?:computer|pc|mechanical|gaming|usb|office|wireless|wired) )*keyboard$/, 2, 85, 250],
    ["mouse", /^(?:(?:computer|pc|optical|gaming|usb|office|wireless|wired) )*mouse$/, 1, 60, 150],
    ["development-board", /^(?:(?:microcontroller|embedded|electronics|development|single board) )*board$/, 0.25, 40, 150],
    ["hand-tool", /^(?:(?:hand|claw|flathead|phillips|adjustable) )?(?:hammer|wrench|screwdriver|pliers|measuring tape)$/, 1, 45, 100],
    ["power-tool", /^(?:(?:cordless|electric|power|circular|chain) )*(?:saw|sander|chainsaw|jigsaw)$/, 5, 180, 450],
    ["computer", /^(?:(?:gaming|desktop|laptop|personal|notebook) )*(?:computer|laptop|notebook|tablet)$/, 12, 650, 2400],
    ["phone", /^(?:(?:mobile|cell|smart) )?phone$|^smartphone$/, 8, 450, 1500],
    ["display", /^(?:(?:computer|gaming|smart|led|lcd) )*(?:monitor|television|tv)$/, 8, 400, 1400],
    ["speaker", /^(?:(?:portable|wireless|bluetooth|smart) )*(?:speaker|loudspeaker|microphone)$/, 3, 160, 500],
    ["kitchen", /^(?:toaster|blender|coffee maker|coffee pot|slow cooker|waffle iron|electric kettle|microwave|frying pan|mixing bowl|dutch oven)$/, 2, 85, 300],
    ["household", /^(?:table lamp|desk lamp|electric fan|space heater|wall clock|analog clock|umbrella|backpack|daypack|rucksack|sleeping bag|folding chair|vacuum cleaner)$/, 2, 100, 300],
    ["sports", /^(?:basketball|volleyball|soccer ball|baseball|barbell|dumbbell|tennis racket|racket|running shoes?)$/, 1, 90, 250],
    ["music", /^(?:electric guitar|acoustic guitar|violin|cello|banjo|accordion|flute)$/, 15, 400, 1800],
    ["camera", /^(?:(?:digital|instant|slr|dslr|mirrorless|action) )?camera$/, 8, 350, 2000],
    ["office", /^(?:(?:office|laser|inkjet|video) )?(?:printer|projector|modem|router|webcam)$/, 4, 175, 750],
    ["accessory", /^(?:(?:camera|travel|folding) )?(?:tripod|binoculars|wallet|purse|handbag)$/, 2, 75, 250],
    ["leisure", /^(?:teddy bear|jigsaw puzzle|water bottle|tennis ball|volleyball|teapot|clothes iron)$/, 1, 40, 100],
    ["bike", /^(?:(?:road|mountain|bmx) )?(?:bike|bicycle)$/, 15, 400, 2000]
  ];

  function offer(source, low, price, high, basis, references = []) {
    // Stabilize the half-cent boundary after percentage arithmetic (e.g. 50% of $17.49).
    const round = value => Math.min(1000000, Math.max(0.01, Math.round(value * 100 + 1e-9) / 100));
    return { source, currency: "USD", quick: round(low), price: round(price), maximum: round(high),
      low: round(low), high: round(high), basis, comparables: [], references };
  }

  function modelStartingPrice(item, profile, records, today, limits) {
    const xbox = Boolean(profile.color);
    const condition = words(item.condition);
    const grade = xbox ? (/\b(?:mint|pristine|like new)\b/.test(condition) ? "mint" : "good") : "used";
    const contextualItem = { ...item, condition: grade, visibleDetails: [item.visibleDetails, item.condition].filter(Boolean).join(" ") };
    const group = new Map();
    for (const record of records) {
      if (record.productId !== profile.id || record.condition !== grade || !compatibleKnownSale(contextualItem, record)) continue;
      const sale = accepted(record, "verified", today, 365);
      if (sale && sale.price >= limits[2] && sale.price <= limits[4]) group.set(sale.id, sale);
    }
    const rows = [...group.values()].sort((a, b) => a.price - b.price);
    if (!rows.length) return null;
    const mid = quantile(rows.map(s => s.price), 0.5);
    const consistent = rows.filter(s => s.price >= mid / 1.75 && s.price <= mid * 1.75);
    if (consistent.length <= rows.length / 2) return null;
    const prices = consistent.map(s => s.price), center = quantile(prices, 0.5);
    const lower = prices.length > 1 ? quantile(prices, 0.25) : center * 0.85;
    const upper = prices.length > 1 ? quantile(prices, 0.75) : center * 1.15;
    const pack = xbox ? "one standard controller" : "a carrying case";
    const basis = profile.label + " starting estimate from " + prices.length + " saved model sale" + (prices.length === 1 ? "" : "s")
      + " within the past year. Assumes a working unit in " + grade + " condition with " + pack + ".";
    return offer("estimated-model", lower, center, upper, basis, consistent);
  }

  function benchmarkFits(id, item, category) {
    const specifications = words([category, item.brand, item.model, item.visibleDetails, item.included, item.notes].filter(Boolean).join(" "));
    // Distinct premium and specialty designs should not inherit entry-level reference prices.
    if (/\b(?:premium|professional|studio monitor|audiophile|collectible|vintage|rare|limited edition|antique|luxury)\b/.test(specifications)) return false;
    if (id === "headphones" && /\b(?:anc|noise canceling|noise cancelling|gaming headset|bose|beats|apple|sennheiser|focal|beyerdynamic|airpods|quietcomfort)\b/.test(specifications)) return false;
    if (id === "controller" && /\b(?:wireless|bluetooth|xbox|playstation|dualsense|dualshock|nintendo|switch|elite)\b/.test(specifications)) return false;
    if ((id === "keyboard" || id === "mouse") && /\b(?:wireless|bluetooth|mechanical|gaming|ergonomic)\b/.test(specifications)) return false;
    if (id === "mug" && /\b(?:insulated|travel|stainless|tumbler|handmade|commemorative|crystal)\b/.test(specifications)) return false;
    if (id === "drill" && /\b(?:impact|corded|hammer|battery included|charger included)\b/.test(specifications)) return false;
    if (id === "drill" && /\b(?:battery|charger|kit)\b/.test(words(item.included))) return false;
    if (id === "backpack" && /\b(?:hiking|tactical|camera|leather|carry on|hydration|technical|backpacking)\b/.test(specifications)) return false;
    if (id === "basketball" && /\b(?:signed|autographed|leather|miniature|mini|official game ball|indoor game)\b/.test(specifications)) return false;
    if (id === "toaster" && /\b(?:4 slice|four slice|convection|oven|commercial|smart toaster)\b/.test(specifications)) return false;
    if (id === "nintendo-switch-lite" && /\b(?:special|edition|oled|nonfunctional|screen only|without charger|no charger)\b/.test(specifications)) return false;
    return true;
  }

  function isBarePico2(item, family) {
    if (family !== "development-board" || words(item.brand) !== "raspberry pi"
      || !/^(?:raspberry pi )?pico ?2$/.test(words(item.model))) return false;
    const absentHeaders = /\b(?:no|without) (?:pre soldered |soldered )?(?:pin )?headers?(?: installed| attached| soldered)?\b/g;
    const packageText = words(item.included || item.accessories).replace(absentHeaders, "").trim();
    if (packageText && !["none", "bare board", "board only", "bare board only", "board", "no accessories"].includes(packageText)) return false;
    const details = words([item.name, item.title, item.category, item.model, item.visibleDetails, item.notes].filter(Boolean).join(" "))
      .replace(absentHeaders, "").replace(/\b(?:no|without) (?:wireless|wi fi)\b/g, "");
    return !/\b(?:pico ?2 ?(?:w|h|wh)|wireless|wifi|wi fi|bluetooth|with (?:pin )?headers?|header equipped|headers? (?:installed|attached|soldered|fitted)|header pins installed|pre soldered|soldered (?:male )?(?:pin )?headers?|kit|enclosure|breadboard|starter pack|display module)\b/.test(details);
  }

  function itemDescription(item) {
    return words([item.name, item.title, item.model, item.condition, item.visibleDetails, item.included, item.notes].filter(Boolean).join(" "))
      .replace(/\b(?:no|without) (?:visible |obvious |signs of )?(?:damage|cracks?|missing parts|stick drift)\b|\bnot (?:broken|cracked|damaged)\b/g, " ");
  }

  function hasProductName(value) {
    if (typeof value !== "string" || value.length > 240) return false;
    const text = value.toLowerCase().trim();
    if (/^(tv|pc|cd|lp|ds|3ds|ps[2-5]|wii)$/.test(text)) return true;
    if (/\b(?:cannot identify|can.t identify|unable to identify|not known|not sure|no model)\b/.test(text)) return false;
    const broad = /^(?:the|some|one|other|possible|possibly|likely|general|generic|unknown|unidentified|unidentifiable|unrecognized|unrecognizable|undetermined|unsure|unclear|miscellaneous|assorted|random|used|new|old|black|white|silver|gray|grey|blue|red|green|brown|yellow|pink|purple|orange|beige|small|medium|large|household|consumer|electronics|electronic|devices?|products?|items?|objects?|equipment|hardware|accessory|accessories|goods|collectibles?|apparel|clothing|furniture|tools?|thing|stuff|category|personal|pictured|photo|image|not|sure|specified|unspecified|unbranded|unlabeled|unmarked|model|brand|maker|gadget|type|shape|shaped|rectangular|square|round|oval|circular|flat|curved|matte|glossy|dark|light|shiny|metal|metallic|plastic|rubber|wooden|transparent|translucent|colored|with|has|finish|edges|surface|sides|good|fair|condition|number|visible|applicable|available|provided|none)$/;
    return (text.match(/[\p{L}\p{N}]+/gu) || []).some(token => token.length >= 3 && /\p{L}/u.test(token) && !broad.test(token));
  }

  function itemForPricing(item) {
    const accessory = namedAccessory(item);
    if (accessory) {
      // A fitted case can name the complete device down to its model number.
      // Keep compatibility wording out of the catalog and retail benchmark lookups.
      const fittedModel = modelWords(item.model);
      const hostModel = fittedModel && profiles.some(profile =>
        profile.model === fittedModel || profile.model === fittedModel.replace(/ /g, ""));
      return { ...item, category: accessory, model: hostModel ? "" : item.model };
    }
    const focalText = value => typeof value === "string" ? value.replace(/\b(?:compatible with|works with|next to|beside|alongside|in the background|for use with|for (?:an? |the )?(?:xbox|playstation|nintendo|iphone|ipad))\b[^.!?\n]*/gi, " ") : "";
    const text = words([item.category, item.model, item.name, item.title, item.visibleDetails].map(focalText).join(" "));
    const inferred = { ...item };
    const specifiedProduct = hasProductName(focalText(item.category));
    for (const field of ["name", "title", "category", "model", "visibleDetails"]) {
      if (item[field] && (!specifiedProduct || field === "visibleDetails")) inferred[field] = focalText(item[field]).trim();
    }
    if (!hasProductName(inferred.category)) {
      const identities = [
        [/\b(?:headphones|wh\s*1000\s*xm\d+)\b/, "Headphones"],
        [/\b(?:gamepad|controller|dualsense|dualshock)\b/, "Game controller"],
        [/\b(?:xbox (?:series|one|360)|nintendo switch|playstation(?: [2345])?|ps[2-5]|game console)\b/, "Game console"],
        [/\b(?:raspberry pi pico|microcontroller board)\b/, "Microcontroller development board"],
        [/\b(?:computer |wireless |usb )?keyboard\b/, "Computer keyboard"],
        [/\b(?:television|tv)\b/, "TV"], [/\b(?:backpack|daypack|rucksack)\b/, "Backpack"],
        [/\b(?:ceramic mug|coffee mug)\b/, "Coffee mug"], [/\bbasketball\b/, "Basketball"],
        [/\btoaster\b/, "Toaster"], [/\b(?:drill driver|power drill)\b/, "Power drill"],
        [/\b(digital audio recorder|optical tachometer|laptop|smartphone|tablet|monitor|camera|calculator|multimeter|thermometer|turntable|amplifier|sewing machine|bicycle|guitar|wristwatch|blender|stand mixer|ipad|iphone|macbook|earbuds|headset|printer|piano|picture frame|photo frame|serving tray)\b/, null],
        [/\b(mug|cup|plate|bowl|jar|vase|pitcher|skillet|pan|pot|bottle|planter|basket|blanket|towel|rug|curtain|pillowcase|tablecloth|shelf|stool|chair|table|bag|shirt|sweater|jacket|scarf|belt)s?\b/, null]
      ];
      const identity = identities.find(([pattern]) => pattern.test(text));
      if (identity) inferred.category = identity[1] || text.match(identity[0])[0];
    }
    if (!hasProductName(inferred.model)) {
      const xbox = text.match(/\b(?:xbox )?series ([sx])(?: (512 ?gb|1 ?tb)(?: (disc)(?: edition)?)?)?\b/);
      const sony = text.match(/\bwh\s*1000\s*xm([45])\b/);
      if (sony && /headphones/i.test(inferred.category)) inferred.model = "WH-1000XM" + sony[1];
      if (xbox && /console/i.test(inferred.category)) inferred.model = "Xbox Series " + [xbox[1], xbox[2], xbox[3]].filter(Boolean).join(" ");
    }
    return inferred;
  }

  function referenceFamily(item, rule) {
    const identity = words([item.category, item.brand, item.model, item.name, item.title].filter(Boolean).join(" "));
    if (/\b(?:elite|edge controller|dualsense edge|dualshock|dual shock|xbox 360|xbox one|aftermarket|third party replica|powera|pdp|for (?:xbox|playstation|ps5)|compatible with)\b/.test(identity)) return rule;
    if (/\b(?:gamepad|controller)\b/.test(identity)) {
      if (!/\bwired\b/.test(identity)) {
        if (/\b(?:dualsense|dual sense)\b/.test(identity) || (words(item.brand) === "sony" && /\b(?:playstation 5|ps5)\b/.test(identity))) return "dualsense";
        if ((/\b(?:1914|series [sx])\b/.test(identity) || /\bshare button\b/.test(words(item.visibleDetails))) && /\b(?:xbox|microsoft)\b/.test(identity)) return "xbox-wireless-controller";
      }
      if (/\b(?:wireless|bluetooth|2 4 ?ghz)\b/.test(identity) && !/\b(?:xbox|microsoft|sony|playstation|nintendo|switch)\b/.test(identity)) return "wireless-gamepad";
    }
    if (/\b(?:nintendo )?switch lite\b/.test(identity) && !/\b(?:shell|screen protector|cover|charger|case|for switch lite)\b/.test(words(item.category))) return "nintendo-switch-lite";
    if (/\b(?:backpack|daypack|rucksack)\b/.test(identity)) return "backpack";
    if (/\bbasketball\b/.test(identity) && !/\b(?:basketball hoop|basketball shoes|basketball card|basketball jersey)\b/.test(identity)) return "basketball";
    if (/\btoaster\b/.test(identity) && !/\b(?:toaster oven|air fryer)\b/.test(identity)) return "toaster";
    return rule;
  }

  function reviewedHint(item, hint, records, today, origin) {
    if (!Number.isFinite(hint) || hint < 0.01 || hint > 1000000 || Math.abs(hint * 100 - Math.round(hint * 100)) > 0.00001) return null;
    const category = words(item.category), model = modelWords(item.model);
    const details = words(item.visibleDetails), capacityOnly = /^\d+(?: \d+)?\s*(?:gb|tb|mb|mah|oz|mm|cm|inches)$/.test(model);
    const modelNamed = !capacityOnly && (hasProductName(item.model) || (hasProductName(item.brand) && /^(?:\d+|[a-z] ?\d|\d ?[a-z])$/.test(model)));
    const named = hasProductName(item.category) || hasProductName(item.name) || hasProductName(item.title)
      || modelNamed;
    if (!named) return null;
    const identity = words([item.category, item.model, item.name, item.title].filter(Boolean).join(" "));
    const condition = itemDescription(item), asIs = impaired(condition);
    const rule = estimateClasses.find(entry => entry[1].test(category));
    const profile = profiles.find(p => p.model === (p.color ? model : model.replace(/ /g, "")));
    const maker = words(item.brand);
    if (profile && ((profile.color && ((hasProductName(item.category) && rule?.[0] !== "console")
      || (hasProductName(maker) && !["microsoft", "xbox", "microsoft xbox"].includes(maker))))
      || (!profile.color && ((hasProductName(item.category) && rule?.[0] !== "headphones")
      || (hasProductName(maker) && maker !== "sony"))))) return null;
    const part = /\b(?:earpads?|ear pads?|faceplate|shell|thumbsticks?|charger|charging dock|case|cover|strap|skin|stand|cable|replacement pads?|box only)\b/;
    const primaryIdentity = identity.replace(/\b(?:with|includes|including|plus) (?:a |one |matching |original |carrying |travel |protective |charging )*(?:case|cover|cable|charger|stand)\b/g, " ");
    if (rule && ["headphones", "console", "phone", "controller"].includes(rule[0]) && part.test(primaryIdentity) && !part.test(category)) return null;
    if (rule?.[0] === "console" && /\b(?:controller|gamepad|remote)\b/.test(model)) return null;
    const specialty = /\b(?:collectible|antique|vintage|luxury|designer|diamond|gold|memorabilia|autographed|limited edition|professional|custom|artwork)\b/.test(identity + " " + condition);
    let ceiling = specialty ? (modelNamed || hasProductName(maker) ? 50000 : 6000)
      : rule ? (modelNamed ? rule[4] * 4 : rule[3] * 4) : (modelNamed || hasProductName(maker) ? 15000 : 2500);
    const researched = origin === "price-check";
    const highValueType = /\b(?:grand piano|thermal (?:imaging )?camera|cinema camera|industrial (?:machine|laser|scanner)|surveying instrument|sports car|oil painting|auction artwork)\b/.test(identity + " " + details);
    // A dollar can be a valid sale, a cheap item or a disclosed parts price. For an ordinary
    // working high-value item, a bare dollar from the model is too little evidence on its own.
    if (hint <= 1 && !asIs && (highValueType || (rule && rule[2] >= 5))) return null;
    if (researched && highValueType) ceiling = modelNamed || hasProductName(maker) ? 1000000 : 250000;
    else if (researched && specialty) ceiling = modelNamed || hasProductName(maker) ? 100000 : 30000;
    else if (researched && !rule) ceiling = modelNamed || hasProductName(maker) ? 50000 : 20000;
    if (part.test(category) && !specialty) ceiling = Math.min(ceiling, modelNamed ? 1200 : 250);
    if (asIs && !specialty && !highValueType) ceiling = Math.min(ceiling, researched ? 30000 : (modelNamed ? 7500 : 1500));
    if (hint > ceiling) return null;
    // A research estimate wildly outside the price of the stated complete SKU may have
    // picked up a box, an accessory or a multi-item lot. Fall back to the independent anchor.
    if (profile && !/\b(?:bundle|lot|multiple|collectible)\b/.test(condition)) {
      const modelSales = records.filter(s => s?.productId === profile.id).map(s => accepted(s, "verified", today, 365))
        .filter(Boolean).map(s => s.price).sort((a, b) => a - b);
      if (modelSales.length >= 3) {
        const typical = quantile(modelSales, 0.5);
        if (hint > typical * 4 || (!asIs && hint < typical * 0.10)) return null;
      }
    }
    const label = item.category || item.name || item.model || "item";
    const source = asIs ? "estimated-as-is" : origin === "price-check" ? "estimated-researched" : "estimated-ai";
    const basis = (origin === "price-check" ? "Black Box price check for " : "Estimate from Black Box identification for ") + label
      + (asIs ? ". All three options use the estimate for the item in its reported as-is condition."
        : ". The lower and upper options are up to 20% below and above the Resellio recommended price.");
    const quote = offer(source, asIs ? hint : hint * 0.8, hint, asIs ? hint : Math.min(ceiling, hint * 1.2), basis);
    quote.origin = origin;
    return quote;
  }

  function initialPriceFor(item, hintAmount, records, asOf) {
    const today = calendarDay(asOf), category = words(item.category);
    const model = modelWords(item.model);
    const profile = profiles.find(p => p.model === (p.color ? model : model.replace(/ /g, "")));
    let limits = estimateClasses.find(rule => rule[1].test(category))
      || (profile && (!category || category === "electronics") && estimateClasses.find(rule => rule[0] === (profile.color ? "console" : "headphones")));
    if (!Number.isFinite(today)) return null;
    const identified = Boolean(model && !["unknown", "unidentified", "unspecified", "not visible", "n a"].includes(model));
    if (!limits) {
      // A specific everyday item can use a modest hint even outside the local catalog.
      // Bare or generic descriptions and items needing specialized valuation abstain.
      const broad = /\b(?:unknown|unidentified|unrecognizable|assorted|miscellaneous|electronics|accessory|accessories|device|item|object|equipment|product|unit|stuff|thing|set|kit|lot)\b/;
      const specialty = /\b(?:antique|artwork|painting|sculpture|memorabilia|collectible|collectable|autographed|luxury|designer|jewelry|jewellery|diamond|gold|silver|gemstone|coin|watch|vehicle|motorcycle|car|property|vintage)\b/;
      const accessory = /\b(?:case|cover|shell|skin|strap|earpads?|cable|charger|adapter|stand|parts?|mount|sleeve)\b/;
      if (category.length < 3 || category.length > 65 || broad.test(category) || specialty.test(category + " " + model)
        || accessory.test(category) || (!identified && category.split(" ").length === 1 && !words(item.brand))) return null;
      limits = ["other", null, 1, 120, words(item.brand) ? 600 : 275];
    }
    const identity = words([item.category, item.model, item.name, item.title].filter(Boolean).join(" "));
    if (/\b(earpads?|ear pads?|replacement pads?|thumbsticks?|faceplate|console skin|battery pack|charging dock|(?:case|cover|cable|charger|stand|mount) for)\b/.test(identity)) return null;
    if (limits[0] === "console" && /\b(controller|gamepad|remote|shell|case|stand)\b/.test(identity)) return null;
    const description = itemDescription(item);
    if (/\b(bundle|lot|(?:two|three|multiple|[2-9]) controllers|extra games?|collectors edition|special edition|limited edition|empty box|box only|case only|shell only|replacement part|parts kit|skin only|replica|counterfeit|new in box|factory sealed|brand new|refurbished)\b/.test(description)
      || words(item.condition) === "new") return null;
    if (impaired(description)) return null;
    if (profile) {
      const quote = modelStartingPrice(item, profile, Array.isArray(records) ? records : [], today, limits);
      if (quote) return quote;
      // A contradictory or excluded package must never turn into a price for the complete model.
      const assumed = { productId: profile.id, condition: profile.color ? "good" : "used", package: profile.color ? "with-controller" : "with-case" };
      if (!compatibleKnownSale({ ...item, condition: "used" }, assumed)) return null;
    }
    const maxHint = identified ? limits[4] : limits[3];
    const saneHint = typeof hintAmount === "number" && Number.isFinite(hintAmount) && hintAmount >= limits[2] && hintAmount <= maxHint;
    // For an incomplete Xbox identification, show the baseline edition assumed in the quote.
    // A matching known color narrows the candidate editions. Never use this for a console-only listing.
    if (!profile && limits[0] === "console" && ["series s", "series x"].includes(model)) {
      const candidates = profiles.filter(p => p.color && p.model.startsWith(model + " "));
      for (const candidate of candidates) {
        const conditional = modelStartingPrice({ ...item, model: candidate.model }, candidate, records, today, limits);
        if (!conditional) continue;
        conditional.source = "estimated-category";
        conditional.benchmarkType = "model-family-sales";
        conditional.basis = "Edition unconfirmed. Uses " + candidate.label + " as a family reference. " + conditional.basis;
        return conditional;
      }
    }
    const skuBenchmark = isBarePico2(item, limits[0]);
    const benchmarkId = skuBenchmark ? "raspberry-pi-pico-2" : referenceFamily(item, limits[0]);
    const specificReference = skuBenchmark || ["nintendo-switch-lite", "xbox-wireless-controller", "dualsense"].includes(benchmarkId);
    const benchmark = (globalThis.priceBenchmarks || []).find(entry => entry.id === benchmarkId);
    const preferHint = identified && saneHint && !specificReference;
    const premiumHeadphoneModel = benchmarkId === "headphones" && /(?:wh\s*1000|quietcomfort|airpods|maxwell|hd\s*[68]\d\d)/.test(model);
    if (!profile && !preferHint && !premiumHeadphoneModel && benchmark && benchmarkFits(benchmarkId, item, category)) {
      const refs = (benchmark.sources || []).filter(ref => {
        const age = today - utcDay(ref.soldOn || ref.observedOn || benchmark.reviewedOn);
        return Number.isFinite(ref.price) && ref.price > 0 && ref.price <= limits[4] && /^https:\/\//.test(ref.url) && age >= 0 && age <= 365;
      });
      if (refs.length && ["used-sales", "new-retail-anchor"].includes(benchmark.sourceType)) {
        const reference = quantile(refs.map(ref => ref.price).sort((a, b) => a - b), 0.5);
        const retail = benchmark.sourceType === "new-retail-anchor";
        const center = retail ? reference * 0.5 : reference;
        const explanation = retail ? "The initial estimate uses 50% of the reference new price, with a range of 35–65%."
          : "The initial estimate uses reference used-sale prices for this category, with a range of 20% in either direction.";
        const estimate = offer(specificReference ? "estimated-model" : "estimated-category",
          center * (retail ? 0.7 : 0.8), center, center * (retail ? 1.3 : 1.2),
          benchmark.label + ". " + benchmark.assumption + " " + explanation, refs);
        estimate.benchmarkType = benchmark.sourceType;
        return estimate;
      }
    }
    if (!saneHint) return null;
    return offer("estimated-ai", Math.max(limits[2], hintAmount * 0.8), hintAmount, Math.min(maxHint, hintAmount * 1.2),
      "Initial estimate from Black Box identification for one used " + (category || limits[0]) + " in working order. The lower and upper options are up to 20% below and above the Resellio recommended price.");
  }

  function limitedSalePrice(rows, baseline, item, today, records) {
    if (rows.length < 1 || rows.length > 2) return null;
    const near = (a, b, factor) => Math.max(a, b) <= Math.min(a, b) * factor;
    const independent = baseline?.origin || baseline?.source === "estimated-model";
    let supporting = rows.filter(row => row.price <= 50000 || reviewedHint(item, row.price, records, today, "price-check"));
    if (supporting.length === 2 && !near(supporting[0].price, supporting[1].price, 1.75)) {
      // An independent item estimate can identify which observation it supports. A midpoint across two markets is meaningless.
      supporting = independent ? supporting.filter(row => near(row.price, baseline.price, 1.4)) : [];
      if (supporting.length !== 1) return null;
    }
    if (!supporting.length) return null;
    const prices = supporting.map(row => row.price);
    const saleMedian = quantile(prices, 0.5);
    if (independent && supporting.length === 1 && !near(saleMedian, baseline.price, 2.5)) return null;
    const corroborated = Boolean(baseline?.origin && near(baseline.price, saleMedian, 1.6));
    const values = corroborated ? [...prices, baseline.price].sort((a, b) => a - b) : prices;
    const center = quantile(values, 0.5);
    const onePrice = prices[0] === prices.at(-1);
    const low = onePrice ? center * 0.85 : Math.min(prices[0], center);
    const high = onePrice ? center * 1.15 : Math.max(prices.at(-1), center);
    const count = supporting.length;
    const basis = count + " distinct matching completed sale" + (count === 1 ? "" : "s") + " within 180 days. "
      + (corroborated ? "The Resellio recommended price is the median of the sale price" + (count === 1 ? "" : "s") + " and the Black Box estimate. " : count === 1 ? "The Resellio recommended price equals the sale price. " : "The Resellio recommended price is halfway between the two sale prices. ")
      + (onePrice ? "The asking range is 15% either side of this initial estimate." : "The asking range spans the supporting sale prices.");
    const quote = offer("estimated-limited-sales", low, center, high, basis, supporting);
    quote.supportingSales = supporting;
    if (corroborated) quote.origin = baseline.origin;
    return quote;
  }

  globalThis.startingPriceFor = function startingPriceFor(item, hintAmount, records = [], asOf = new Date(), hintProvenance = false, searchedSales = []) {
    const draftFields = ["name", "title", "category", "brand", "model", "color", "condition", "visibleDetails", "included", "notes"];
    if (!item || !draftFields.some(field => typeof item[field] === "string" && item[field].trim())) return null;
    const source = hintProvenance === true || hintProvenance === "price-check" ? "price-check"
      : hintProvenance === "photo" ? "photo" : null;
    const reviewed = itemForPricing(item);
    const recent = Array.isArray(records) ? records : [];
    const offline = initialPriceFor(reviewed, source ? null : hintAmount, recent, asOf);
    const today = calendarDay(asOf);
    const current = source && reviewedHint(reviewed, hintAmount, recent, today, source);
    // A nominal or plainly unrelated quote cannot displace an independent anchor for the same ordinary item.
    const nominal = offline?.price > 10 && current?.price < offline.price * 0.075 && current.source !== "estimated-as-is";
    const baseline = current && !nominal ? current : offline;
    const sales = matchingSales(reviewed, recent, [], searchedSales, today);
    return limitedSalePrice(sales, baseline, reviewed, today, recent) || baseline ||
      offer("placeholder", 1, 1, 1, "Unvalued item. $1 is an editable placeholder until you choose a price or find matching sales.");
  };
})();
