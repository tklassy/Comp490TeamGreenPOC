"use strict";

function identityWords(value) {
  return (String(value || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(" ");
}

function sellerNameMatchesRecognition(name, recognized) {
  const { brand = "", model = "", category = "", color = "" } = recognized;
  const known = model ? [model, brand + " " + model, model + " " + category, brand + " " + model + " " + category] :
    [category, brand + " " + category];
  const target = identityWords(name);
  return Boolean(target) && known.some(value =>
    identityWords(value) === target || identityWords(value + " " + color) === target);
}

// A seller may have named the item in the notes of an older listing. Accept an
// explicit label and keep the other sentences, including defects and inclusions.
function sellerReviewedItem(fields, recognized = {}) {
  const item = { ...fields };
  const notes = String(fields.notes || "");
  let noteName = "";
  const label = /(^|[\n;]|[.!?]\s+)[ \t]*(?:(?:(?:actual|correct|seller['’]s?)\s+)?(?:item name|product name|listing name|name)\s*(?::|=|\bis\b)|(?:this|it|(?:the|this) (?:item|product)) is (?:called|named|actually (?:an?|the)))\s*/gi;
  const matches = Array.from(notes.matchAll(label));
  let remaining = notes;
  for (const match of matches.reverse()) {
    const from = match.index + match[0].length;
    const tail = notes.slice(from);
    // Periods inside model numbers, decimal measurements and names stay intact.
    const stop = /[;\r\n]|[.!?](?=\s|$)|,\s*(?=(?:includes?|comes with|used|tested|missing|has|works|with a|without|pickup|pick up)\b)/gi;
    let end = tail.length;
    for (const boundary of tail.matchAll(stop)) {
      if (boundary[0] === "." && /\b(?:Dr|Mr|Mrs|St|No|Inc|Co)$/i.test(tail.slice(0, boundary.index))) continue;
      end = boundary.index;
      break;
    }
    const candidate = tail.slice(0, end).trim();
    if (!candidate || candidate.length > 240) continue;
    if (!noteName) noteName = candidate;
    remaining = remaining.slice(0, match.index) + match[1] + remaining.slice(from + end).replace(/^[.,;:!? \t]+/, "");
  }
  const typed = String(fields.name || "").trim();
  const emptyName = /^(?:unknown|unsure|unspecified|none|n\/?a|not (?:known|provided|sure))\.?$/i;
  item.name = (emptyName.test(typed) ? "" : typed) || (emptyName.test(noteName) ? "" : noteName);
  item.notes = remaining.trim().replace(/^[;:\s]+|[;:\s]+$/g, "");
  if (!item.name) return item;

  if (sellerNameMatchesRecognition(item.name, recognized)) return item;
  const namedProduct = identityWords(item.name.split(/\b(?:for|compatible with|replacement for|works with)\b/i)[0]);
  // Never mix features or prices from a different recognized item into the
  // seller's correction. Keep their own edits and labels explicit in the name.
  for (const key of ["category", "brand", "model", "color", "condition", "visibleDetails"]) {
    if (!recognized[key] || item[key] !== recognized[key]) continue;
    const value = identityWords(item[key]);
    if (key === "category" && (" " + namedProduct).endsWith(" " + value)) continue;
    if (["brand", "color"].includes(key) && (" " + namedProduct + " ").includes(" " + value + " ")) continue;
    item[key] = "";
  }
  return item;
}

// Used by photo recognition, imported replies and manual listings, including offline.
function makeDraft(item) {
  item = sellerReviewedItem(item);
  function clean(value) {
    const text = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
    return /^(?:unknown|unidentified|n\/?a|unspecified|not (?:known|provided|visible|specified))\.?$/i.test(text) ? "" : text;
  }

  function words(text) {
    return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(" ");
  }

  function contains(whole, part) {
    const target = words(part);
    return Boolean(target) && (" " + words(whole) + " ").includes(" " + target + " ");
  }

  function joinName(first, next) {
    if (!next || contains(first, next)) return first;
    if (!first || contains(next, first)) return next;
    const parts = next.split(" ");
    while (parts.length > 1 && contains(first, parts[0])) parts.shift();
    return first + " " + parts.join(" ");
  }

  function sentence(text) {
    if (!text) return "";
    if (!/^[a-z][A-Z]/.test(text)) text = text.charAt(0).toUpperCase() + text.slice(1);
    return /[.!?]["')\]]?$/.test(text) ? text : text + ".";
  }

  // A category can establish what a product is for, even without an AI summary.
  // Only use purposes shared by products of that type. Do not infer specs or operation.
  const purposes = [
    [/\b(?:microcontroller(?: development)? board|raspberry pi pico(?: 2)?\b)/i, "for programming electronics projects, such as reading sensors or controlling LEDs"],
    [/\b(?:optical|laser|non[- ]?contact) tachometer\b/i, "for measuring rotational speed without touching the rotating part"],
    [/\btachometer\b/i, "for measuring rotational speed in RPM"],
    [/\b(?:(?:handheld|portable|digital) (?:audio |voice |field )?recorder|(?:field|voice|audio) recorder)\b/i, "for recording interviews, rehearsals or sounds on location"],
    [/\bxbox series s\b/i, "for playing digital Xbox games"],
    [/\b(?:game|gaming|video game) consoles?\b/i, "for playing video games"],
    [/\bover[- ]ear headphones\b/i, "with ear cups that fit around the ears"],
    [/\b(?:digital|dslr|mirrorless|film) camera\b/i, "for taking photographs"],
    [/\b(?:drill driver|drill\/driver|cordless drill|power drill)\b/i, "for drilling holes and driving screws"],
    [/\b(?:digital )?multimeter\b/i, "for taking electrical measurements"],
    [/\b(?:coffee |tea |travel )?mug\b/i, "for coffee or tea"],
    [/\b(?:backpack|rucksack)\b/i, "for carrying everyday gear"],
    [/\b(?:computer |mechanical |wireless |gaming )keyboard\b/i, "for typing on a computer"],
    [/\b(?:computer|pc|desktop) monitor\b/i, "for use as a computer display"],
    [/\b(?:stand|hand) mixer\b/i, "for mixing batters and doughs"],
  ];

  function splitSentences(text) {
    return text.split(/(?<=[.!?])\s+(?=[\p{Lu}\p{N}])|;\s*/u).map(part => part.trim()).filter(Boolean);
  }
  const disclosure = /\b(?:wear|worn|scuff\w*|scratch\w*|chip(?:ped|s)?|crack\w*|dent\w*|tear|torn|fray\w*|stain\w*|missing|bent|loose|broken|rust\w*|damag\w*|peeling|discolor\w*)\b/i;

  // Older recognition replies sometimes describe how the object was identified.
  // Only the listing copy is filtered. The review form keeps the original evidence.
  function buyerFeature(part) {
    const commentary = /\b(?:looks like|appears to be|seems to be|suggests? (?:that|it)|identif(?:y|ies|ied|ying)|serial number|model number|branding|logo|wordmark|markings|text reads|label (?:reads|says)|pictured alongside|based on|possibly|probably|cannot (?:tell|confirm))\b/i;
    const unsupported = /\b(?:tested|fully functional|works (?:well|perfectly|great|fine|as intended|like new)|(?:turns|powers) on|in working (?:order|condition)|guaranteed|authentic|genuine|never used|comes with|included|i(?:'ve| have)? (?:use|used|bought)|we (?:use|used|bought))\b/i;
    const geometry = /\b(?:circular|rectangular|rounded|square|oblong|cylindrical|box[- ]shaped|silhouette|shape|outline|profile|finish|colou?r(?:ed|ing)?|housing|casing|body|shell)\b/i;
    const useful = /\b(?:adjustable|padded|cushion\w*|hinge\w*|fold\w*|detachable|removable|replaceable|lined|insulated|handle\w*|zipper\w*|strap\w*|pocket\w*|compartment\w*|port\w*|socket\w*|connectors?|headers?|pads|output\w*|input\w*|jack\w*|mount\w*|control\w*|dial\w*|button\w*|screen\w*|display\w*|microphone\w*|lens|thread\w*|capacity|oz|mm|cm|inches|steel|wood|ceramic|leather|glass|wear|scuff\w*|scratch\w*|chip\w*|crack\w*|dent\w*|tear|frayed)\b/i;
    let text = part.replace(/[.!?]+$/, "").trim();
    const caption = /^(?:the|this) (?:photo|image|picture) (?:shows|depicts)\b/i.test(text);
    text = text.replace(/^(?:in (?:this|the) (?:photo|image|picture),\s*|(?:the|this) (?:photo|image|picture) (?:shows|depicts) (?:that )?)/i, "");
    // Preserve a useful feature preceding a separate branding clause.
    text = text.replace(/(?:,\s*(?:and )?|\s+with\s+)(?:a |an |the |its )?(?:[\w-]+ ){0,2}(?:brand(?:ing)?|logo|wordmark)\b.*$/i, "");
    if (!text || commentary.test(text) || unsupported.test(text) ||
        /\b(?:photo(?:graphed)?|image|picture|background|visible label|sticker (?:reads|says))\b/i.test(text) ||
        (geometry.test(text) && !useful.test(text))) return "";
    const shown = /^(?:(?:you can see|there (?:is|are))\s+(.+)|(.+?)\s+(?:is|are|can be) (?:also )?(?:visible|pictured|shown|seen)(.*))$/i.exec(text);
    if (shown || (caption && /^(?:a|an|the)\s/i.test(text) && !/\b(?:has|have|holds?|fits?|is|are)\b/i.test(text))) {
      let feature = shown ? (shown[1] || shown[2] + shown[3]).trim() : text;
      if (!useful.test(feature)) return "";
      feature = feature.replace(/^(?:a|an|the)\s/i, article => article.toLowerCase());
      feature = feature.replace(/^[A-Z][a-z]/, first => first.toLowerCase());
      if (!/^(?:a|an|the|two|three|four|\d+)\s/i.test(feature) &&
          /^\S+(?:[- ]\S+){0,2}\s+(?:port|connector|jack|button|handle|screen|display|socket|dial|lens)\b/i.test(feature)) {
        feature = (/^(?:[aeio]|LCD\b|HDMI\b)/i.test(feature) ? "an " : "a ") + feature;
      }
      return "It has " + feature;
    }
    return text;
  }

  const category = clean(item.category);
  const color = clean(item.color);
  const identity = joinName(clean(item.brand), clean(item.model));
  const sellerName = clean(item.name);
  const name = sellerName || joinName(identity, category);
  // Keep proper names and acronyms, including iPhone, USB and Xbox.
  const noun = category.replace(/^(?:[A-Z][a-z-]+)(?=$|\s)/, first =>
    /^(?:Xbox|PlayStation|Nintendo|Switch|Sony|Apple|Samsung|Canon|Microsoft|Kindle|GoPro)$/i.test(first) ? first : first.toLowerCase());
  const proseName = joinName(sellerName || identity, noun);
  const showColor = Boolean(name && color && !contains(name, color));
  const title = sellerName || (name ? name + (showColor ? " - " + color : "") : (color ? color + " item" : "Item for sale"));
  const paragraphs = [[], []];
  function add(group, text) {
    if (text && !paragraphs.flat().some(existing => contains(existing, text))) paragraphs[group].push(sentence(text));
  }

  const summary = splitSentences(clean(item.productSummary)).map(buyerFeature).filter(Boolean);
  const accessory = /\b(?:case|cover|stand|mount|bag|sleeve|supply|cable|charger)s?(?:$|\s+(?:for|with|and)\b)/i.test(category);
  const purpose = !summary.length && !accessory && purposes.find(([pattern]) => pattern.test(proseName));
  const base = proseName || "item for sale";
  const lead = (showColor || (!name && color) ? color.toLowerCase() + " " : "") + base;
  add(0, lead + (purpose ? " " + purpose[1] : ""));
  for (const part of summary) add(0, part);
  for (const part of splitSentences(clean(item.visibleDetails))) {
    const clauses = part.split(/,\s+and\s+(?=(?:the|it|its|a|an|there)\b)/i);
    const features = clauses.map(buyerFeature).filter(feature => {
      const subject = feature.replace(/^it has (?:a |an |the )?/i, "");
      // The summary carries seller-facing language. Only carry additional visible
      // disclosures into it; appearance cues remain available during review.
      return feature && (!summary.length || disclosure.test(feature)) && !paragraphs[0].some(existing => contains(existing, subject));
    });
    if (features.length) add(0, features.join(", and "));
  }

  const condition = clean(item.condition);
  const grade = /^(?:(used)\s*[-–—,:/]\s*)?(like[- ]new|excellent|very good|good|fair|poor)(?:\s+(used))?(?:\s+condition)?[.!]?$/i.exec(condition);
  if (grade) {
    add(1, grade[2].toLowerCase().replace("like new", "like-new") + (grade[1] || grade[3] ? " used" : "") + " condition");
  } else if (/^used[.!]?$/i.test(condition)) {
    add(1, "Previously used");
  } else {
    // Early imports put recognition captions in the condition field along with wear.
    for (const part of splitSentences(condition)) {
      const limited = /^(no (?:obvious |apparent |visible )?(?:damage|wear|scratches|scuffs)) (?:is|are) visible on the (?:photographed|pictured|visible) (side|surface)\b[.!]?$/i.exec(part);
      if (limited) {
        add(1, limited[1] + " on the " + limited[2] + " shown");
      } else if (/\b(?:is|are|can be) (?:visible|pictured|shown)|(?:the|this) (?:photo|image|picture) (?:shows|depicts)\b/i.test(part)) {
        const feature = buyerFeature(part);
        if (disclosure.test(part)) add(1, feature || part);
        else if (!summary.length) add(0, feature);
      } else add(1, part);
    }
  }
  const included = clean(item.included);
  if (/^(none|nothing(?: else)?|no extras|no accessories)\.?$/i.test(included)) {
    add(1, "No accessories are included");
  } else if (included) {
    if (/^(?:includes?\b|comes with\b|does(n't| not)\b|missing\b|no\b|without\b|only\b)|\b(?:included|only)\b/i.test(included)) add(1, included);
    else {
      let contents = included.replace(/^with\s+/i, "").replace(/^(?:One|Two|Three|Four|An?|The|Original|Carrying|Foam|Power|Case|Controller|Cable|Charger|Spare|Protective)\b/, word => word.toLowerCase());
      if (/^(?:(?:original|carrying|foam|power|spare|protective|USB(?:-[ABC])?|HDMI)\s+)*(?:case|controller|cable|charger|windscreen|adapter|battery|pouch|pedal)\b/i.test(contents)) {
        contents = (/^(?:[aeio]|HDMI\b)/i.test(contents) ? "an " : "a ") + contents;
      }
      add(1, "Includes " + contents);
    }
  }
  for (const line of item.notes.split(/\r?\n/)) {
    for (const part of splitSentences(clean(line))) add(1, part);
  }

  const editedTitle = title.length > 250 ? title.slice(0, 249).trimEnd() + "." : title;
  return { title: editedTitle, description: paragraphs.filter(group => group.length).map(group => group.join(" ")).join("\n\n") };
}
