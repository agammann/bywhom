// ByWhom's credit engine is deliberately local and literal. A URL or page title
// supplies context to the UI, but neither is evidence of a publication credit.

const MAX_PASTE_LENGTH = 60_000;
const MAX_LINE_LENGTH = 500;
const MAX_NAME_LENGTH = 120;
const FIELDS = ['writer', 'host', 'origin'];
const NEWSROOM_ENDING = '(?:News|Press|Times|Post|Wire|Daily|Network|Media|Service|Agency|Tribune|Journal|Chronicle|Gazette|Herald)';

export function safeUrl(value) {
  if (typeof value !== 'string') return null;
  const candidate = value.trim();
  if (!/^https?:\/\//i.test(candidate) || candidate.length > 2048 || /[\s\\<>"'\u0000-\u001f\u007f]/.test(candidate)) return null;
  try {
    const url = new URL(candidate);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

function linksIn(value) {
  const links = [];
  for (const match of value.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const candidate = match[0].replace(/[),.;!?]+$/, '');
    const url = safeUrl(candidate);
    if (url && !links.includes(url)) links.push(url);
  }
  return links;
}

function cleanName(value) {
  if (typeof value !== 'string') return null;
  const name = value
    .replace(/\s*\(?https?:\/\/[^\s<>"']+\)?/gi, '')
    .replace(/^[\s:–—-]+|[\s,.;:–—-]+$/g, '')
    .trim();
  if (!name || name.length > MAX_NAME_LENGTH || name.split(/\s+/).length > 16) return null;
  if (/[<>\r\n\u0000-\u001f\u007f]|\b(?:javascript|data|vbscript):/i.test(name)) return null;
  if (!/[\p{L}\p{N}]/u.test(name)) return null;
  return name;
}

function looksLikeBareByline(name) {
  // "By" also starts ordinary prose. Without a more explicit writer label,
  // accept only name-shaped words, initials and conventional name particles.
  // Unicode letters/marks and uncased scripts are intentional; this is not an
  // English-only or two-word-name rule. Uncertain text stays unknown.
  const words = name.normalize('NFC').split(/\s+/);
  const particle = /^(?:al|ap|ben|bin|bint|da|de|del|della|den|der|di|dos|du|el|ibn|la|le|van|von|zu|zur|of|the)$/;
  const nameWord = /^(?:[\p{Lu}\p{Lt}\p{Lo}][\p{L}\p{M}'’\-‐‑]*\.?|(?:[\p{Lu}\p{Lt}]\.)+|[dlo]['’][\p{Lu}\p{Lt}][\p{L}\p{M}]*|(?:al|el)-[\p{Lu}\p{Lt}][\p{L}\p{M}]*)$/u;
  // A short time expression can have exactly the same capitalization as a
  // name. It is not sufficient evidence of authorship on its own.
  if (/^(?:(?:this|next|last)\s+)?(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|tomorrow|yesterday|today|tonight|noon|midnight|dawn|dusk)(?:\s+(?:morning|afternoon|evening|night))?$/i.test(name)) return false;
  return words.some(word => nameWord.test(word))
    && words.every(word => nameWord.test(word) || particle.test(word));
}

function writerNames(value, bareBy = false) {
  let byline = value.trim();
  // A separated newsroom affiliation identifies neither a second author nor an origin.
  byline = byline.replace(/\s+[-–—]\s+[^\n<>]+$/, '');
  byline = byline.replace(new RegExp(`,\\s*[^,\\n<>]{1,80}\\b${NEWSROOM_ENDING}$`, 'i'), '');
  byline = byline.replace(new RegExp(`\\s+(?:of|for)\\s+[^\\n<>]{1,80}\\b${NEWSROOM_ENDING}$`, 'i'), '');
  byline = byline.replace(/,\s*(?:(?:senior|staff|contributing|freelance|associate)\s+)?(?:reporter|journalist|writer)\b.*$/i, '');
  const names = splitWriterList(byline);
  return bareBy && !names.every(looksLikeBareByline) ? [] : names;
}

function splitWriterList(value) {
  // A comma before a doctoral credential is not a coauthor separator.
  // Keep the original wording in the evidence record.
  value = value.replace(/,\s*Ph\.?D\.?(?=\s*(?:$|[,;&]|\band\b))/gi, '');
  // Match the same name as "Pat Doe Jr." without swallowing a following coauthor.
  value = value.replace(/,\s*(Jr\.?)(?=\s*(?:$|[,;&]|\band\b))/g, ' $1');
  const parts = value.split(/\s*(?:,\s*(?:and\s+)?|\s+and\s+|\s+&\s+|\s*;\s*)/i);
  const names = parts.map(cleanName);
  return names.every(Boolean) ? names : [];
}

function metadataWriterNames(value, explicitClaims) {
  if (typeof value !== 'string') return [];
  // The page may place a newsroom affiliation inside an author.name string.
  // Only interpret it as an affiliation when an explicit byline carries the
  // same complete wording and independently names the person. Otherwise keep
  // the full metadata claim visible as a possible disagreement.
  const affiliation = value.match(new RegExp(`^(.+?)\\s+[-–—,]\\s+([^,\\n<>]{1,80}\\b${NEWSROOM_ENDING})$`, 'i'));
  if (affiliation) {
    const person = cleanName(affiliation[1]);
    const rawClaim = nameKey(value);
    const corroborated = person && explicitClaims.some(claim => claim.source !== 'metadata'
      && claim.names.some(name => nameKey(name) === nameKey(person))
      && claim.evidence.some(item => nameKey(item.evidence).endsWith(rawClaim)));
    if (corroborated) return [person];
  }
  return splitWriterList(value);
}

function makeRecord(name, raw, location, source) {
  const record = {
    name,
    evidence: raw,
    where: location.where,
    source,
    links: linksIn(raw),
  };
  if (Number.isSafeInteger(location.line) && location.line > 0) record.line = location.line;
  return record;
}

function addClaim(claims, field, value, raw, location, source, bareBy = false) {
  const names = field === 'writer' ? writerNames(value, bareBy) : [cleanName(value)];
  if (!names.length || names.some(name => !name)) return false;
  const evidence = names.map(name => makeRecord(name, raw, location, source));
  claims[field].push({names, evidence, source});
  return true;
}

function isPublicationDate(value) {
  const month = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';
  const day = '\\d{1,2}(?:st|nd|rd|th)?';
  const date = value.trim().replace(/\.$/, '').replace(/\s+/g, ' ')
    .replace(/^(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)\.?,? /i, '')
    // The remaining text must still match a whole date below.
    .replace(/,? (?:at )?(?:(?:0?[1-9]|1[0-2]):[0-5]\d ?[ap]\.?m|(?:[01]?\d|2[0-3]):[0-5]\d)$/i, '');
  return /^(?:\d{4}|\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4})$/.test(date)
    || new RegExp(`^(?:${month} ${day}|${day} ${month})(?:,? \\d{4})?$`, 'i').test(date)
    || new RegExp(`^${month} \\d{4}$`, 'i').test(date);
}

function parseLine(claims, raw, location, source) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_LINE_LENGTH) return;
  const line = raw.trim();

  const inline = line.match(/^([^|<>.!?]{1,80}?)\s*\|\s*(By|Written by|Reported by|Story by)\s*:?[ \t]+(.+)$/i);
  if (inline) {
    if (addClaim(claims, 'writer', inline[3], raw, location, source, inline[2].toLowerCase() === 'by')) {
      addClaim(claims, 'host', inline[1], raw, location, source);
    }
    return;
  }

  const republication = line.match(/^This (?:article|story|piece) (?:is|was) republished from (.+?) under a Creative Commons licen[cs]e\.(?: Read the original article\.)?$/i);
  if (republication) {
    addClaim(claims, 'origin', republication[1], raw, location, source);
    return;
  }

  const writer = line.match(/^(?:(by|written by|reported by|story by)\s*:?|author\s*:)\s+(.+)$/i);
  if (writer) {
    addClaim(claims, 'writer', writer[2], raw, location, source, writer[1]?.toLowerCase() === 'by');
    return;
  }

  // Without a colon, require a publication name with a familiar newsroom ending.
  const publisher = line.match(/^Published by\s+([^\s:].*)$/i);
  if (publisher) {
    const name = cleanName(publisher[1]);
    if (name && looksLikeBareByline(name) && new RegExp(`\\s${NEWSROOM_ENDING}$`, 'i').test(name)) {
      addClaim(claims, 'host', name, raw, location, source);
    }
    return;
  }

  const patterns = [
    ['host', /^(?:publication|published by|hosting publication)\s*:\s*(.+)$/i],
    ['origin', /^(?:(?:this (?:article|story|piece) (?:was|is) )?originally published (?:by|in|on)|originating publication|republished (?:from|courtesy of))\s*:?\s+(.+)$/i],
  ];
  for (const [field, pattern] of patterns) {
    const match = line.match(pattern);
    if (match) {
      if (field === 'origin' && isPublicationDate(match[1])) return;
      addClaim(claims, field, match[1], raw, location, source);
      return;
    }
  }
}

function parseText(claims, text, where, source, firstLine = 1) {
  if (typeof text !== 'string') return;
  text.split(/\r?\n/).forEach((raw, index) => {
    parseLine(claims, raw, {where, line: firstLine + index}, source);
  });
}

export function nameKey(value) {
  return value.normalize('NFC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
}

function nameSet(claim) {
  return [...new Set(claim.names.map(nameKey))].sort().join('\u0000');
}

function finalize(claims) {
  return Object.fromEntries(FIELDS.map(field => {
    const groups = claims[field];
    const distinct = new Set(groups.map(nameSet));
    const status = !groups.length ? 'unknown' : distinct.size > 1 ? 'conflict' : groups.some(group => group.source !== 'metadata') ? 'credited' : 'metadata';
    return [field, {status, evidence: groups.flatMap(group => group.evidence)}];
  }));
}

function emptyClaims() {
  return {writer: [], host: [], origin: []};
}

function addMetadata(claims, field, entries) {
  if (!Array.isArray(entries)) return;
  const writerGroups = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const names = field === 'writer' ? metadataWriterNames(entry.name, claims.writer) : [cleanName(entry.name)];
    if (!names.length || names.some(name => !name)) continue;
    const evidence = typeof entry.evidence === 'string' && entry.evidence ? entry.evidence : entry.name;
    const where = typeof entry.where === 'string' && entry.where ? entry.where : 'Article metadata';
    const records = names.map(name => makeRecord(name, evidence, {where}, 'metadata'));
    if (field === 'writer') {
      // Authors in one structured array share a claim ID. Independent meta
      // tags or JSON-LD articles must not become an invented coauthor list.
      const claimId = typeof entry.claimId === 'string' && entry.claimId.length > 0 && entry.claimId.length <= 100
        ? entry.claimId : Symbol();
      if (!writerGroups.has(claimId)) writerGroups.set(claimId, {names: [], evidence: [], source: 'metadata'});
      const group = writerGroups.get(claimId);
      group.names.push(...names);
      group.evidence.push(...records);
    } else {
      claims.host.push({names, evidence: records, source: 'metadata'});
    }
  }
  if (field === 'writer') claims.writer.push(...writerGroups.values());
}

export function analyzeCapture(capture) {
  const input = capture && typeof capture === 'object' ? capture : {};
  const claims = emptyClaims();
  // The selected string is only a claim if it actually contains an explicit credit.
  parseText(claims, input.selection, 'Selected text', 'selected');
  if (Array.isArray(input.visibleLines)) {
    for (const item of input.visibleLines) {
      if (!item || typeof item !== 'object') continue;
      const where = typeof item.where === 'string' && item.where ? item.where : 'Visible page text';
      parseText(claims, item.text, where, 'visible', Number.isSafeInteger(item.line) && item.line > 0 ? item.line : 1);
    }
  }
  addMetadata(claims, 'writer', input.metadataAuthors);
  addMetadata(claims, 'host', input.metadataSiteNames);
  return finalize(claims);
}

export function extractPasted(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Paste article text with its credit lines first.');
  if (text.length > MAX_PASTE_LENGTH) throw new Error('Please use 60,000 characters or fewer.');
  const claims = emptyClaims();
  parseText(claims, text, 'Pasted text', 'pasted');
  return finalize(claims);
}
