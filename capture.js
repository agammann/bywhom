/*
 * One-shot page capture. Chrome injects this file only after the user clicks
 * the extension action; the value of the final expression is returned by
 * chrome.scripting.executeScript. No page state is changed or network used.
 */
(() => {
  "use strict";

  const MAX_TEXT = 60000;
  const MAX_SELECTION = 30000;
  const MAX_LINE = 800;
  const MAX_VISIBLE_LINES = 100;
  const MAX_METADATA_ITEMS = 24;
  const MAX_JSON_LD_SCRIPTS = 20;
  const MAX_JSON_LD_LENGTH = 500000;

  const clean = (value) => typeof value === "string" ? value.trim() : "";
  const limit = (value, length) => clean(value).slice(0, length);
  const looksLikeUrl = (value) => /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|\.\.?\/|www\.)/i.test(clean(value));
  const result = {
    url: limit(location.href, 2048),
    title: limit(document.title, 500),
    selection: "",
    visibleLines: [],
    metadataAuthors: [],
    metadataSiteNames: [],
  };

  // Capture the selection before inspecting the DOM. Form and editable field
  // values are outside the article-reading scope, even when selected.
  try {
    const selected = window.getSelection();
    const anchor = selected?.anchorNode?.nodeType === Node.ELEMENT_NODE
      ? selected.anchorNode
      : selected?.anchorNode?.parentElement;
    const fromEditor = anchor?.closest("input, textarea, select, [contenteditable], form");
    if (selected?.rangeCount && !selected.isCollapsed && !fromEditor) {
      const range = selected.getRangeAt(0);
      const common = range.commonAncestorContainer;
      const root = common.nodeType === Node.TEXT_NODE ? common.parentElement : common;
      const text = limit(selected.toString(), MAX_SELECTION);
      if (text && isVisible(root)) result.selection = visibleLines(root, text, range).join("\n").trim();
    }
  } catch (_) {
    // Unusual documents can deny selection access. Other evidence still works.
  }

  let remaining = Math.max(0, MAX_TEXT - result.url.length - result.title.length - result.selection.length);
  const takeBudget = (...values) => {
    const needed = values.reduce((sum, value) => sum + String(value).length, 0);
    if (needed > remaining) return false;
    remaining -= needed;
    return true;
  };

  const metadataKeys = new Set();
  function addMetadata(bucket, nameValue, evidenceValue, whereValue, claimIdValue) {
    if (bucket.length >= MAX_METADATA_ITEMS) return;
    const name = clean(nameValue);
    const evidence = clean(evidenceValue);
    const where = clean(whereValue);
    const claimId = clean(claimIdValue);
    if (!name || !evidence || !where || !claimId || name.length > 300 || evidence.length > 300) return;
    if (looksLikeUrl(name)) return;
    const key = `${bucket === result.metadataAuthors ? "author" : "site"}\u0000${name}\u0000${where}\u0000${claimId}`;
    if (metadataKeys.has(key) || !takeBudget(name, evidence, where, claimId)) return;
    metadataKeys.add(key);
    bucket.push({ name, evidence, where, claimId });
  }

  // A meta value is a publisher-supplied claim, not a verified author credit.
  try {
    let metaIndex = 0;
    for (const meta of document.querySelectorAll("meta[name], meta[property]")) {
      const claimId = `meta:${++metaIndex}`;
      const key = clean(meta.getAttribute("name") || meta.getAttribute("property")).toLowerCase();
      const value = clean(meta.getAttribute("content"));
      if (!value) continue;
      if (key === "author" || key === "article:author") {
        addMetadata(result.metadataAuthors, value, value, `metadata: meta[${meta.hasAttribute("name") ? "name" : "property"}=${key}]`, claimId);
      } else if (key === "og:site_name" || key === "application-name") {
        addMetadata(result.metadataSiteNames, value, value, `metadata: meta[${meta.hasAttribute("name") ? "name" : "property"}=${key}]`, claimId);
      }
    }
  } catch (_) {
    // A malformed DOM node should not prevent visible credit capture.
  }

  const isArticleType = (type) => {
    const values = Array.isArray(type) ? type : [type];
    return values.some((value) => typeof value === "string" &&
      /(?:^|[/#])(?:Article|NewsArticle|BlogPosting)$/i.test(value));
  };
  const nonUrlName = (value) => typeof value === "string" && !looksLikeUrl(value);

  function addStructuredNames(target, value, where, claimId) {
    const entries = Array.isArray(value) ? value : [value];
    for (const entry of entries.slice(0, MAX_METADATA_ITEMS)) {
      if (nonUrlName(entry)) {
        addMetadata(target, entry, entry, where, claimId);
      } else if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const name = entry.name;
        if (nonUrlName(name)) addMetadata(target, name, name, `${where}.name`, claimId);
      }
    }
  }

  function structuredArticleMatchesPage(node) {
    const reference = (value) => typeof value === "string" ? value :
      value && typeof value === "object" ? value.url || value["@id"] : "";
    const references = [reference(node.url), reference(node.mainEntityOfPage), reference(node["@id"])]
      .filter((value) => typeof value === "string" && value && value !== "#" &&
        (looksLikeUrl(value) || value.startsWith("#")));
    if (!references.length) return true;
    try {
      const current = new URL(location.href);
      const pageKey = (url) => `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
      return references.some((value) => pageKey(new URL(value, current)) === pageKey(current));
    } catch (_) { return false; }
  }

  function visitStructured(node, scriptNumber, depth, seen) {
    if (!node || depth > 8 || seen.count++ > 2000) return;
    if (Array.isArray(node)) {
      for (const item of node.slice(0, 200)) visitStructured(item, scriptNumber, depth + 1, seen);
      return;
    }
    if (typeof node !== "object") return;
    if (isArticleType(node["@type"]) && structuredArticleMatchesPage(node)) {
      const type = Array.isArray(node["@type"]) ? node["@type"].find(isArticleType) : node["@type"];
      const label = typeof type === "string" ? type.split(/[/#]/).pop() : "Article";
      const where = `metadata: JSON-LD script ${scriptNumber} ${label}`;
      const claimId = `jsonld:${scriptNumber}:${seen.count}`;
      addStructuredNames(result.metadataAuthors, node.author, `${where}.author`, claimId);
      addStructuredNames(result.metadataSiteNames, node.publisher, `${where}.publisher`, claimId);
    }
    // Search only schema graph/main-entry containers. Walking arbitrary
    // properties can accidentally import related articles' credit claims.
    if (node["@graph"]) visitStructured(node["@graph"], scriptNumber, depth + 1, seen);
    if (node.mainEntity) visitStructured(node.mainEntity, scriptNumber, depth + 1, seen);
  }

  try {
    let number = 0;
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      if (++number > MAX_JSON_LD_SCRIPTS) break;
      const raw = script.textContent || "";
      if (!raw || raw.length > MAX_JSON_LD_LENGTH) continue;
      try { visitStructured(JSON.parse(raw), number, 0, { count: 0 }); } catch (_) { /* Invalid JSON-LD is ignored. */ }
    }
  } catch (_) {
    // Metadata is opportunistic. Never let it block visible text capture.
  }

  function isVisible(element, checkAncestors = true) {
    if (!(element instanceof Element)) return false;
    try {
      for (let current = element; current; current = current.parentElement) {
        if (current.hasAttribute("hidden") || current.hasAttribute("inert") ||
            current.getAttribute("aria-hidden") === "true") return false;
        const style = getComputedStyle(current);
        if (style.display === "none" || style.visibility === "hidden" ||
            style.visibility === "collapse" || style.contentVisibility === "hidden" ||
            Number(style.opacity) === 0) return false;
        if (style.display !== "contents" && (style.overflowX !== "visible" || style.overflowY !== "visible")) {
          const box = current.getBoundingClientRect();
          if (!box.width || !box.height) return false;
        }
        if (!checkAncestors) break;
      }
      if (getComputedStyle(element).display === "contents") return true;
      const boxes = element.getClientRects();
      const width = Math.max(window.innerWidth || 0, document.documentElement.clientWidth || 0);
      for (const box of boxes) {
        if (box.width > 0 && box.height > 0 && box.right > 0 && box.left < width) return true;
      }
    } catch (_) { /* A detached or exotic element is not reliable evidence. */ }
    return false;
  }

  // innerText and selections can include transparent or clipped descendants.
  // Keep the browser's original lines and numbering, but require each line to
  // have a visible source. A hidden duplicate must not veto a visible byline.
  function visibleLines(root, text, range) {
    const lines = text.split(/\r?\n/);
    const normalize = line => line.trim().replace(/\s+/g, " ").toLowerCase();
    const sources = new Map();
    let current = "";
    let hidden = false;
    let filtered = false;
    function finishLine() {
      const key = normalize(current);
      if (key) {
        if (!sources.has(key)) sources.set(key, []);
        sources.get(key).push(!hidden);
      }
      current = "";
      hidden = false;
    }

    function append(text, excluded = false) {
      const fragments = text.split(/\r?\n/);
      for (let i = 0; i < fragments.length; i++) {
        if (i) finishLine();
        current += fragments[i];
        if (excluded && fragments[i].trim()) hidden = filtered = true;
      }
    }

    function visit(element) {
      const style = getComputedStyle(element);
      if (style.display === "none") return;
      const block = !["inline", "inline-block", "contents"].includes(style.display);
      if (block || element.tagName === "BR") finishLine();
      const excluded = !isVisible(element, false) || blocked(element) || (!range && inRelatedCard(element, root));
      if (excluded) {
        append(element.innerText || "", true);
      } else {
        for (const child of element.childNodes) {
          if (range && !range.intersectsNode(child)) continue;
          if (child.nodeType === Node.ELEMENT_NODE) visit(child);
          if (child.nodeType === Node.TEXT_NODE) {
            const start = child === range?.startContainer ? range.startOffset : 0;
            const end = child === range?.endContainer ? range.endOffset : child.length;
            const raw = child.data.slice(start, end);
            append(["normal", "nowrap"].includes(style.whiteSpace) ? raw.replace(/\s+/g, " ") : raw);
          }
        }
      }
      if (block) finishLine();
    }
    visit(root);
    if (!filtered) return lines;
    finishLine();
    return lines.map(line => sources.get(normalize(line))?.shift() ? line : "");
  }

  function blocked(element) {
    return Boolean(element.closest("form, nav, [role=navigation], [role=search], input, textarea, select, button, [contenteditable], template"));
  }

  // Related-story cards can sit inside an otherwise correct <article> or
  // <main>. Their bylines belong to those cards, not to the open story. Keep
  // this narrower than a blanket footer exclusion so republishing credits at
  // the end of the article remain available.
  const RELATED_CARD_SELECTOR = [
    "aside", "[class*=related i]", "[id*=related i]", "[class*=recommend i]",
    "[class*=recirc i]", "[class*=article-pre-footer__post i]",
    "[class*=story-card i]", "[class*=post-card i]",
  ].join(", ");

  function inRelatedCard(element, primary) {
    const card = element.closest(RELATED_CARD_SELECTOR);
    return Boolean(card && card !== primary && primary.contains(card));
  }

  function label(element) {
    const tag = element.tagName.toLowerCase();
    const id = element.id && /^[a-zA-Z][\w-]{0,45}$/.test(element.id) ? `#${element.id}` : "";
    const className = typeof element.className === "string"
      ? element.className.split(/\s+/).find((item) => /^[a-zA-Z][\w-]{0,45}$/.test(item))
      : "";
    return `<${tag}${id || (className ? `.${className}` : "")}>`;
  }

  const seenVisible = new Set();
  function addVisibleLine(textValue, whereValue, lineNumber) {
    if (result.visibleLines.length >= MAX_VISIBLE_LINES) return;
    const text = clean(textValue);
    const where = clean(whereValue);
    if (!text || text.length > MAX_LINE || seenVisible.has(text)) return;
    if (!takeBudget(text, where)) return;
    seenVisible.add(text);
    result.visibleLines.push({ text, where, line: lineNumber });
  }

  const creditLine = /^author\s*:\s+|(?:^|\|\s*)(?:by|written by|reported by|story by)\s*:?\s+|^\s*(?:(?:hosting|originating)\s+)?publication\s*:\s*\S|^\s*(?:publisher|source publication)\s*:\s*\S|\b(?:originally|first|previously)\s+published\b|\b(?:republished|reprinted|syndicated)\b|\b(?:published|distributed|provided)\s+by\b|\bcourtesy of\b|^\s*source\s*:/i;
  const explicitSelectors = [
    "[rel~=author]", "[itemprop=author]", "[class*=byline i]", "[id*=byline i]",
    "[class*=author i]", "[id*=author i]", "[class*=republish i]",
    "[class*=syndicat i]", "[class*=publisher i]", "[class*=source-credit i]",
    "[class*=article-credit i]", "[data-testid*=byline i]",
  ].join(",");

  // Prefer the article containing the page heading, then the substantial
  // article inside main. This prevents unrelated sidebar cards and teaser
  // articles from donating a byline to the current story.
  let primary = document.body;
  try {
    const main = [...document.querySelectorAll("main, [role=main]")]
      .find((item) => isVisible(item) && !blocked(item));
    const articles = [...document.querySelectorAll("article")]
      .filter((item) => isVisible(item) && !blocked(item)).slice(0, 30);
    const heading = [...document.querySelectorAll("h1")].find((item) => isVisible(item));
    const headingArticle = heading && articles.find((item) => item.contains(heading));
    const candidates = main ? articles.filter((item) => main.contains(item)) : articles;
    const lengthOf = (item) => Math.min((item.innerText || "").length, 100000);
    const substantial = candidates.sort((a, b) => lengthOf(b) - lengthOf(a))[0];
    primary = headingArticle || (substantial && lengthOf(substantial) >= 250 ? substantial : null) ||
      main || document.body;
  } catch (_) { /* Fall back to the document body. */ }

  try {
    let checked = 0;
    // A body-wide class search would import credits from related-story cards.
    const elements = primary && primary !== document.body
      ? primary.querySelectorAll(explicitSelectors) : [];
    for (const element of elements) {
      if (++checked > 500 || result.visibleLines.length >= MAX_VISIBLE_LINES) break;
      if (blocked(element) || inRelatedCard(element, primary) || !isVisible(element)) continue;
      const text = typeof element.innerText === "string" ? element.innerText : "";
      const lines = visibleLines(element, text);
      if (lines.length > 12) continue; // A large author archive or menu is not a credit line.
      for (let index = 0; index < lines.length; index++) {
        addVisibleLine(lines[index], `visible text: ${label(element)}`, index + 1);
      }
    }
  } catch (_) { /* Continue with the article text. */ }

  try {
    if (primary && isVisible(primary)) {
      const lines = visibleLines(primary, primary.innerText || "");
      // The body fallback has no reliable story boundary; inspect only its
      // early content rather than importing late related-story lists.
      const count = Math.min(lines.length, primary === document.body ? 120 : 5000);
      for (let index = 0; index < count; index++) {
        if (result.visibleLines.length >= MAX_VISIBLE_LINES || remaining < 100) break;
        const line = clean(lines[index]);
        if (line && line.length <= MAX_LINE && creditLine.test(line)) {
          addVisibleLine(line, `visible text: ${label(primary)}`, index + 1);
        }
      }
    }
  } catch (_) {
    // Some documents do not expose innerText; return what was captured.
  }

  return result;
})()
