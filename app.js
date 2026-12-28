"use strict";

/* MineralClass 1.3.0
 *
 * ULOŽENÉ ÚDAJE V ZARIADENÍ (localStorage)
 *  mineralclass-saved-v1       pôvodný zoznam zo staršej verzie. Táto verzia ho
 *                              iba číta, nikdy ho nemení ani nemaže.
 *  mineralclass-saved-v1-seen  kópia pôvodného zoznamu, ktorá už bola prevzatá
 *  mineralclass-collection-v2  aktuálna zbierka
 *  mineralclass-undo           stav zbierky pred posledným mazaním alebo importom
 *  mineralclass-last-export    dátum poslednej vytvorenej zálohy
 */

const APP_VERSION = "1.3.0";
const KEY_V1 = "mineralclass-saved-v1";
const KEY_V1_SEEN = "mineralclass-saved-v1-seen";
const KEY = "mineralclass-collection-v2";
const KEY_UNDO = "mineralclass-undo";
const KEY_EXPORT = "mineralclass-last-export";

const SCHEMA_VERSION = 2;
const BACKUP_TYPE = "mineralclass-backup";
const BACKUP_VERSION = 1;
const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
const MAX_TEXT = 20000;
const WIKI_TIMEOUT_MS = 12000;
const WIKI_PREFIX = "https://en.wikipedia.org/";

const $ = id => document.getElementById(id);

let current = null;          // práve zobrazený výsledok
let mineralDatabase = null;  // odborná databáza (minerals.json)
let databaseSources = {};    // zoznam zdrojov z databázy
let lookupNumber = 0;        // aby starší pomalý výsledok neprepísal novší

/* ---------- Pomocné funkcie ---------- */

const enc = s => encodeURIComponent(String(s).trim());

const text = value =>
  typeof value === "string" ? value.slice(0, MAX_TEXT) : "";

const now = () => new Date().toISOString();

const newId = () =>
  globalThis.crypto?.randomUUID?.() ||
  "r-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);

function normalizeName(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .trim()
    .replace(/\s+/g, " ");
}

function formatDate(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("sk-SK");
}

function showMessage(msg, error = false) {
  $("message").textContent = msg;
  $("message").style.color = error ? "#a33" : "#66736d";
}

/* ---------- Odborná databáza ---------- */

// Kontrola správnosti: chybný záznam sa nezobrazí, ostatné fungujú ďalej.
function validMinerals(items) {
  const ids = new Set();
  return items.filter(m => {
    const problem =
      !m || typeof m.id !== "string" || typeof m.name !== "string" ? "chýba ID alebo názov"
      : ids.has(m.id) ? "opakované ID"
      : m.strunz?.code && !/^\d{1,2}\.[A-Z]{2}\.\d{2}[a-z]?$/.test(m.strunz.code) ? "neplatný Strunzov kód"
      : [m.strunz, m.formula, m.crystal_system, m.hardness].some(x =>
          x?.status === "verified" && !x.sources?.length) ? "overený údaj bez zdroja"
      : "";
    if (problem) {
      console.error("Chybný záznam databázy:", m?.id, problem);
      return false;
    }
    ids.add(m.id);
    return true;
  }).filter((m, index, all) => {
    // Odroda musí patriť k existujúcemu záznamu, ktorý sám nie je odrodou.
    if (!m.parent_id) return true;
    const parent = all.find(x => x.id === m.parent_id);
    if (parent && !parent.parent_id) return true;
    console.error("Chybný záznam databázy:", m.id, "neplatný základný minerál");
    return false;
  });
}

// Druh záznamu: nie všetko v zbierke je samostatný minerál.
const TYPES = {
  mineral: { kind: "Minerál z vlastnej databázy" },
  variety: { kind: "Odroda minerálu", tag: "odroda",
    message: "Odroda, nie samostatný minerál. Vzorec a zaradenie patria základnému minerálu." },
  group: { kind: "Skupina minerálov", tag: "skupina",
    message: "Skupina príbuzných minerálov, nie jeden minerál. Presný minerál treba určiť samostatne." },
  mixture: { kind: "Zmes minerálov", tag: "zmes",
    message: "Nejde o samostatný minerál." },
  rock: { kind: "Hornina, nie minerál", tag: "hornina",
    message: "Hornina, nie minerál. Vzorec ani Strunzov kód preto nemá." },
  glass: { kind: "Prírodné sklo, nie minerál", tag: "prírodné sklo",
    message: "Prírodné sklo, nie minerál. Vzorec ani Strunzov kód preto nemá." },
  term: { kind: "Všeobecný pojem", tag: "pojem",
    message: "Všeobecný pojem, nie názov minerálu." }
};
const typeOf = mineral => TYPES[mineral.type] || TYPES.mineral;

async function loadDatabase() {
  if (mineralDatabase) return mineralDatabase;

  try {
    const response = await fetch("./minerals.json");
    if (!response.ok) throw Error("HTTP " + response.status);

    const data = await response.json();
    if (data.schema_version !== 2 || !Array.isArray(data.minerals)) {
      throw Error("Nesprávna štruktúra databázy.");
    }

    databaseSources = data.sources || {};
    mineralDatabase = validMinerals(data.minerals);
    return mineralDatabase;
  } catch (error) {
    console.warn("Vlastná databáza nie je dostupná:", error);
    return [];
  }
}

const mineralNames = mineral => [
  mineral.name,
  ...(mineral.synonyms || []),
  ...Object.values(mineral.names || {}).flat()
].map(normalizeName).filter(Boolean);

const findAllByName = (minerals, name) =>
  minerals.filter(m => mineralNames(m).includes(normalizeName(name)));

// Vráti minerál iba vtedy, keď názov patrí práve jednému.
function findByName(minerals, name) {
  const found = findAllByName(minerals, name);
  return found.length === 1 ? found[0] : null;
}

// Počet preklepov medzi dvoma slovami (Levenshteinova vzdialenosť).
function typoCount(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    row = next;
  }
  return row[b.length];
}

// Podobné názvy: najprv čiastočná zhoda, potom preklepy. Nič sa nevyberá samo.
function findSimilar(minerals, name) {
  const q = normalizeName(name);
  if (q.length < 3) return [];
  const allowed = q.length >= 7 ? 2 : q.length >= 4 ? 1 : 0;

  return minerals
    .map(mineral => {
      const names = mineralNames(mineral);
      const score = Math.min(...names.map(n =>
        n.startsWith(q) ? 0
          : n.includes(q) ? 1
          : Math.abs(n.length - q.length) <= allowed && typoCount(n, q) <= allowed
            ? 1 + typoCount(n, q) : 99
      ));
      return { mineral, score };
    })
    .filter(x => x.score < 99)
    .sort((a, b) => a.score - b.score || a.mineral.name.localeCompare(b.mineral.name))
    .slice(0, 8)
    .map(x => x.mineral);
}

const localName = mineral => mineral.names?.sk?.[0] || mineral.name;

function displayName(mineral) {
  const sk = localName(mineral);
  return sk === mineral.name ? sk : `${sk} (${mineral.name})`;
}

const listName = mineral =>
  displayName(mineral) + (typeOf(mineral).tag ? " – " + typeOf(mineral).tag : "");

const findById = id =>
  (mineralDatabase || []).find(m => m.id === id) || null;

/* ---------- Záznamy zbierky ----------
 * Záznam oddeľuje údaje používateľa (user) od informácií z vyhľadávania (info).
 * Odborné údaje sa do zbierky nekopírujú, čítajú sa z databázy podľa databaseId.
 */

function makeRecord(data) {
  const user = data.user || {};
  const info = data.info || {};
  const url = text(info.sourceUrl);

  const entered = (Array.isArray(data.entered) ? data.entered : [])
    .map(x => text(x).trim())
    .filter(Boolean);

  return {
    uid: text(data.uid) || newId(),
    databaseId: text(data.databaseId) || null,
    name: text(data.name).trim() || entered[0] || "Bez názvu",
    entered,
    user: {
      name: text(user.name),
      strunz: text(user.strunz),
      note: text(user.note),
      formula: text(user.formula)
    },
    info: {
      kind: info.kind === "candidate" ? "candidate" : "own",
      description: text(info.description),
      sourceTitle: text(info.sourceTitle),
      // Zo zálohy sa prijme iba odkaz na Wikipédiu, nič iné.
      sourceUrl: url.startsWith(WIKI_PREFIX) ? url : ""
    },
    legacyNote: data.legacyNote === true,
    addedAt: text(data.addedAt) || null,
    updatedAt: text(data.updatedAt) || null
  };
}

// Zlúči texty tak, aby sa nič nestratilo a nič sa neopakovalo.
function mergeText(mine, other) {
  if (!other.trim()) return mine;
  if (!mine.trim()) return other;
  const lines = new Set(mine.split("\n").map(x => x.trim()));
  const known = other.split("\n").every(x => lines.has(x.trim()));
  return known ? mine : mine + "\n" + other;
}

function mergeRecords(a, b) {
  const merged = makeRecord(a);

  for (const item of b.entered) {
    if (!merged.entered.some(x => normalizeName(x) === normalizeName(item))) {
      merged.entered.push(item);
    }
  }

  merged.user.note = mergeText(a.user.note, b.user.note);

  // Pri dvoch rozdielnych hodnotách ostane prvá, druhá sa zapíše do poznámky.
  for (const [field, label] of [
    ["name", "názov"], ["strunz", "Strunz"], ["formula", "vzorec"]
  ]) {
    const mine = a.user[field];
    const other = b.user[field];
    if (!mine) merged.user[field] = other;
    else if (other && other !== mine) {
      merged.user.note = mergeText(
        merged.user.note, `Ďalšia uložená hodnota (${label}): ${other}`
      );
    }
  }

  merged.databaseId = a.databaseId || b.databaseId;
  merged.legacyNote = a.legacyNote || b.legacyNote;
  if (!a.info.description && b.info.description) merged.info = { ...b.info };

  const dates = [a.addedAt, b.addedAt].filter(Boolean).sort();
  merged.addedAt = dates[0] || null;
  return merged;
}

// Priradí záznamy k minerálom databázy (Alofán = Allophane = MIN000001).
function linkRecord(record, minerals) {
  if (record.databaseId) return record;

  const mineral = [record.name, ...record.entered]
    .map(name => findByName(minerals, name))
    .find(Boolean);
  // Pri názve, ktorý označuje aj horninu (dolomit), rozhodne používateľ.
  if (!mineral || mineral.ambiguity || mineral.type === "term") return record;

  const linked = makeRecord(record);
  linked.databaseId = mineral.id;
  if (!linked.user.name && !mineralNames(mineral).includes(normalizeName(record.name))) {
    linked.user.name = record.name;
  }
  linked.name = mineral.name;
  return linked;
}

function sameRecord(a, b) {
  if (a.uid === b.uid) return true;
  if (a.databaseId || b.databaseId) return a.databaseId === b.databaseId;
  const names = a.entered.map(normalizeName);
  return b.entered.some(x => names.includes(normalizeName(x)));
}

// Pridá záznamy k existujúcim. Nikdy nič neodstráni.
function combine(existing, incoming, minerals) {
  const result = [];
  const stats = { added: 0, merged: 0, unchanged: 0 };

  const put = (item, count) => {
    const record = linkRecord(item, minerals);
    const index = result.findIndex(x => sameRecord(x, record));
    if (index < 0) {
      result.push(record);
      if (count) stats.added++;
      return;
    }
    const merged = mergeRecords(result[index], record);
    const changed = JSON.stringify(merged) !== JSON.stringify(result[index]);
    result[index] = merged;
    if (count) changed ? stats.merged++ : stats.unchanged++;
  };

  existing.forEach(item => put(item, false));
  incoming.forEach(item => put(item, true));
  return { records: result, stats };
}

/* ---------- Čítanie a zápis zbierky ---------- */

function readCollection() {
  const raw = localStorage.getItem(KEY);
  if (raw === null) return { ok: true, records: [] };

  try {
    const data = JSON.parse(raw);
    if (data?.schemaVersion !== SCHEMA_VERSION || !Array.isArray(data.records)) {
      throw Error("Neznáma štruktúra zbierky.");
    }
    return {
      ok: true,
      records: data.records.filter(x => x && typeof x === "object").map(makeRecord)
    };
  } catch (error) {
    console.error("Zbierka sa nedá prečítať:", error);
    return { ok: false, records: [], raw };
  }
}

const records = () => readCollection().records;

function setItemChecked(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    throw Error("V zariadení nie je dosť miesta alebo je ukladanie zakázané.");
  }
  if (localStorage.getItem(key) !== value) {
    throw Error("Zápis sa nepodarilo overiť.");
  }
}

function writeCollection(items) {
  // Nečitateľnú zbierku nikdy neprepíš bez odloženia jej pôvodného obsahu.
  const state = readCollection();
  if (!state.ok) setItemChecked(KEY + "-poskodena-" + Date.now(), state.raw);

  setItemChecked(KEY, JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    records: items
  }));
}

function rememberForUndo(label) {
  setItemChecked(KEY_UNDO, JSON.stringify({ at: now(), label, records: records() }));
}

// Spustí zmenu a zrozumiteľne ohlási, ak sa nepodarí uložiť.
function guarded(action) {
  try {
    action();
    return true;
  } catch (error) {
    showMessage("Zmena sa neuložila: " + error.message + " Doterajšie údaje ostali zachované.", true);
    return false;
  }
}

/* ---------- Prevzatie údajov zo staršej verzie ---------- */

// Texty, ktoré do poznámky vkladala samotná aplikácia, nie používateľ.
const OLD_APP_TEXTS = [
  "",
  "—",
  "Opis nie je dostupný.",
  "Opis zatiaľ nie je doplnený v našej databáze.",
  "Presný článok sa nenašiel. Identifikácia minerálu nie je potvrdená.",
  "Online vyhľadávanie sa nepodarilo. Údaje treba overiť v odbornom zdroji."
];
const OLD_APP_STRUNZ = "NEOVERENÉ – pracovný údaj: 9.ED.20 (Silikáty a germanáty)";
const OLD_DB_NAME = "Allophane";

function convertV1(items) {
  return items
    .filter(x => x && typeof x === "object" && !Array.isArray(x))
    .map(item => {
      const databaseId = text(item.databaseId) || null;
      const canonical = text(item.canonical).trim();
      const entered = text(item.entered).trim() || canonical;
      const note = text(item.note);
      const strunz = text(item.strunz);
      const ownNote = OLD_APP_TEXTS.includes(note.trim()) ? "" : note;

      return makeRecord({
        databaseId,
        name: databaseId ? OLD_DB_NAME : canonical || entered,
        entered: [entered],
        user: {
          name: databaseId && canonical !== OLD_DB_NAME ? canonical : "",
          strunz: strunz === OLD_APP_STRUNZ ? "" : strunz,
          note: ownNote,
          formula: text(item.formula)
        },
        // Stará verzia miešala text z Wikipédie s poznámkou. Pri záznamoch mimo
        // databázy sa to nedá rozlíšiť, preto sa text zachová a označí.
        legacyNote: !databaseId && ownNote !== ""
      });
    });
}

function migrateV1(minerals) {
  const raw = localStorage.getItem(KEY_V1);
  if (raw === null || raw === localStorage.getItem(KEY_V1_SEEN)) return;

  let items;
  try {
    items = JSON.parse(raw);
  } catch {
    items = undefined;
  }
  if (items === null) return;
  if (!Array.isArray(items)) {
    throw Error("Pôvodný zoznam sa nedá prečítať. Nič sa nezmazalo; vytvor zálohu, obsahuje aj pôvodný obsah.");
  }

  const state = readCollection();
  if (!state.ok) return;

  const { records: merged } = combine(state.records, convertV1(items), minerals);
  if (merged.length) writeCollection(merged);
  setItemChecked(KEY_V1_SEEN, raw);
}

/* ---------- Výsledky vyhľadávania ---------- */

function databaseView(mineral, entered) {
  return {
    kind: "database",
    databaseId: mineral.id,
    entered,
    name: mineral.name,
    mineral,
    description: ""
  };
}

const plainView = (kind, entered, extra = {}) => ({
  kind, databaseId: null, entered, name: entered,
  description: "", ...extra
});

function recordView(record) {
  const mineral = record.databaseId && findById(record.databaseId);
  const entered = record.entered[0] || record.name;
  if (mineral) return { ...databaseView(mineral, entered), uid: record.uid };

  return {
    ...plainView(record.info.kind, entered),
    uid: record.uid,
    databaseId: record.databaseId,
    name: record.name,
    description: record.info.description,
    sourceTitle: record.info.sourceTitle,
    sourceUrl: record.info.sourceUrl
  };
}

function findRecord(view, items = records()) {
  if (!view) return null;
  if (view.uid) {
    const byUid = items.find(x => x.uid === view.uid);
    if (byUid) return byUid;
  }
  if (view.databaseId) {
    return items.find(x => x.databaseId === view.databaseId) || null;
  }
  const entered = normalizeName(view.entered);
  return items.find(x => !x.databaseId && (
    x.entered.some(name => normalizeName(name) === entered) ||
    (view.kind === "candidate" && x.info.kind === "candidate" &&
      normalizeName(x.name) === normalizeName(view.name))
  )) || null;
}

// Vráti { type: "mineral" | "other" | "ambiguous" | "missing", ... }
async function askWikipedia(name) {
  const url = WIKI_PREFIX + "w/api.php?action=query&redirects=1" +
    `&titles=${enc(name)}` +
    "&prop=extracts|templates|pageprops|info&inprop=url" +
    "&exintro=1&explaintext=1&exchars=1200" +
    "&tltemplates=Template:Infobox%20mineral&ppprop=disambiguation" +
    "&format=json&formatversion=2&origin=*";

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WIKI_TIMEOUT_MS);
  let data;
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw Error("HTTP " + response.status);
    data = await response.json();
  } finally {
    clearTimeout(timer);
  }

  const page = data?.query?.pages?.[0];
  if (data?.error || !page) throw Error("Neočakávaná odpoveď.");
  if (page.missing || page.invalid) return { type: "missing" };
  if (page.pageprops && "disambiguation" in page.pageprops) {
    return { type: "ambiguous", title: page.title };
  }
  // Za možný minerál sa považuje iba článok s mineralogickou tabuľkou.
  if (!page.templates?.length) return { type: "other", title: page.title };

  return {
    type: "mineral",
    title: page.title,
    extract: text(page.extract),
    url: text(page.fullurl).startsWith(WIKI_PREFIX) ? page.fullurl : ""
  };
}

// online = true: používateľ odmietol podobné názvy a chce hľadať na Wikipédii.
async function lookup(input, online = false) {
  const name = input.trim();
  const number = ++lookupNumber;
  const show = (view, msg, error = false) => {
    if (number !== lookupNumber) return;
    current = view;
    render();
    showMessage(msg, error);
  };

  $("result").classList.add("hidden");
  $("candidates").classList.add("hidden");
  current = null;

  if (name.length > 100 || /[|#<>[\]{}\u0000-\u001f]/.test(name)) {
    showMessage("Názov obsahuje nepovolené znaky alebo je príliš dlhý.", true);
    return;
  }

  showMessage("Prehľadávam vlastnú mineralogickú databázu…");
  const minerals = await loadDatabase();
  if (number !== lookupNumber) return;

  const exact = findAllByName(minerals, name);
  if (exact.length === 1) {
    show(databaseView(exact[0], name), exact[0].ambiguity ||
      typeOf(exact[0]).message ||
      "Minerál bol nájdený vo vlastnej databáze. Pri každom údaji je uvedený stav overenia a zdroj.");
    return;
  }
  if (exact.length > 1) {
    showCandidates(exact, name);
    showMessage(`Názov „${name}“ patrí viacerým záznamom. Vyber správny.`);
    return;
  }

  const own = findRecord(plainView("own", name));
  if (own) {
    show({ ...recordView(own), entered: name },
      "Tento názov máš vo svojej zbierke. V odbornej databáze zatiaľ nie je.");
    return;
  }

  const similar = online ? [] : findSimilar(minerals, name);
  if (similar.length) {
    showCandidates(similar, name);
    showMessage(`Názov „${name}“ v databáze presne nie je. Nemyslíš niektorý z týchto názvov?`);
    return;
  }

  if (!navigator.onLine) {
    show(plainView("unconfirmed", name),
      `Si offline. „${name}“ nie je v databáze uloženej v zariadení. Po pripojení na internet to skús znova.`, true);
    return;
  }

  showMessage("Vo vlastnej databáze sa nenašiel. Skúšam Wikipédiu…");

  let found;
  try {
    found = await askWikipedia(name);
  } catch (error) {
    console.warn("Wikipédia:", error);
    show(plainView("unconfirmed", name), navigator.onLine
      ? "Wikipédia teraz neodpovedá, názov sa preto nepodarilo overiť. Skús to neskôr."
      : "Pripojenie sa prerušilo, názov sa preto nepodarilo overiť. Skús to po pripojení na internet.", true);
    return;
  }

  // Wikipédia presmerovala na minerál, ktorý v databáze máme (napr. ľudový názov).
  const known = found.type === "mineral" &&
    findByName(minerals, found.title.replace(/ \(mineral\)$/, ""));
  if (known) {
    if (number !== lookupNumber) return;
    showCandidates([known], name, false);
    showMessage(`Wikipédia pod názvom „${name}“ vedie článok „${found.title}“. Môže ísť o iný názov alebo odrodu tohto minerálu:`);
    return;
  }

  if (found.type === "mineral") {
    show(plainView("candidate", name, {
      name: found.title,
      description: found.extract,
      sourceTitle: found.title,
      sourceUrl: found.url
    }), "Možný minerál podľa anglickej Wikipédie. Nie je v našej databáze a treba ho overiť v odbornom zdroji.");
  } else if (found.type === "ambiguous") {
    show(plainView("unconfirmed", name),
      `Názov „${name}“ má viac významov, minerál sa preto neurčil. Skús presnejší anglický názov.`, true);
  } else if (found.type === "other") {
    show(plainView("unconfirmed", name),
      `Minerál „${name}“ sa nenašiel. Wikipédia pod týmto názvom vedie článok „${found.title}“, ktorý nie je označený ako minerál – môže ísť o horninu alebo iný pojem. Skús anglický názov minerálu.`, true);
  } else {
    show(plainView("unconfirmed", name),
      `Minerál „${name}“ sa nenašiel. Skontroluj pravopis alebo skús anglický názov.`, true);
  }
}

/* ---------- Zobrazenie ---------- */

const STATUS_LABELS = {
  verified: "Overené",
  partial: "Čiastočne overené",
  unverified: "Neoverené",
  unknown: "Neznáme"
};

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content) node.textContent = content;
  return node;
}

// Zápis Fe^{3+}_{2}O_{4} zobrazí s hornými a dolnými indexmi.
function appendFormula(parent, formula) {
  for (const part of formula.split(/([_^]\{[^}]*\})/)) {
    if (/^[_^]\{/.test(part)) {
      parent.append(element(part[0] === "_" ? "sub" : "sup", "", part.slice(2, -1)));
    } else if (part) {
      parent.append(part);
    }
  }
}

function sourceUrl(key, mineral) {
  const name = mineral.source_names?.[key] || mineral.name;
  const url = databaseSources[key]?.url;
  return url?.startsWith("https://") ? url.replace("{name}", enc(name)) : "";
}

// Riadok pod údajom: stav overenia, odkazy na zdroje a poznámka.
function appendStatus(parent, data, mineral) {
  const status = STATUS_LABELS[data?.status] ? data.status : "unknown";
  const line = element("div", "proof");
  line.append(element("span", "badge " + status, STATUS_LABELS[status]));

  (data?.sources || []).forEach((key, index) => {
    line.append(index ? ", " : " Zdroj: ");
    const label = databaseSources[key]?.name || key;
    const url = sourceUrl(key, mineral);
    if (url) addLink(line, label, url);
    else line.append(label);
  });
  parent.append(line);
  if (data?.note) parent.append(element("div", "proof", data.note));
}

function showCandidates(minerals, name, offerOnline = true) {
  const box = $("candidateList");
  box.innerHTML = "";

  for (const mineral of minerals) {
    const button = element("button", "secondary", listName(mineral));
    button.type = "button";
    button.onclick = () => openMineral(mineral, name);
    box.append(button);
  }
  if (offerOnline) {
    const other = element("button", "text-btn", `Žiadny z nich – hľadať „${name}“ na Wikipédii`);
    other.type = "button";
    other.onclick = () => lookup(name, true);
    box.append(other);
  }
  $("candidates").classList.remove("hidden");
}

function openMineral(mineral, entered = localName(mineral)) {
  lookupNumber++;
  $("candidates").classList.add("hidden");
  current = databaseView(mineral, entered);
  render();
  showMessage(mineral.ambiguity || typeOf(mineral).message || "");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderClasses() {
  const box = $("classList");
  box.innerHTML = "";
  const minerals = mineralDatabase || [];
  if (!minerals.length) {
    box.append(element("p", "muted", "Databáza sa nenačítala. Skús aplikáciu otvoriť znova."));
    return;
  }

  const groups = new Map();
  const others = [];
  for (const m of minerals) {
    if (!m.strunz?.code) {
      others.push(m);
      continue;
    }
    const key = m.strunz.class;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  }

  for (const [key, items] of [...groups].sort((a, b) => a[0] - b[0])) {
    const details = element("details", "class-group");
    details.append(element("summary", "",
      `${key} – ${items[0].strunz.class_name} (${items.length})`));

    let subclass = "";
    items.sort((a, b) => a.strunz.code.localeCompare(b.strunz.code) ||
      localName(a).localeCompare(localName(b), "sk"));
    for (const m of items) {
      if (m.strunz.subclass !== subclass) {
        subclass = m.strunz.subclass;
        details.append(element("p", "hint", `${subclass} ${m.strunz.subclass_name || ""}`.trim()));
      }
      details.append(classItem(m, m.strunz.code));
    }
    box.append(details);
  }

  if (others.length) {
    const details = element("details", "class-group");
    details.append(element("summary", "", `Odrody, skupiny, horniny a iné (${others.length})`));
    others.sort((a, b) => localName(a).localeCompare(localName(b), "sk"));
    others.forEach(m => details.append(classItem(m, typeOf(m).tag || "bez kódu")));
    box.append(details);
  }
}

function classItem(mineral, label) {
  const button = element("button", "class-item", "");
  button.type = "button";
  button.append(element("strong", "", displayName(mineral)), element("span", "", label));
  button.onclick = () => openMineral(mineral);
  return button;
}

const KIND_LABELS = {
  candidate: "Možný minerál – nepotvrdené",
  own: "Vlastný neoverený záznam",
  unconfirmed: "Nepotvrdený názov"
};

function addLink(parent, label, url) {
  const a = document.createElement("a");
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = label;
  parent.append(a);
}

function sourceLinks(view) {
  const box = $("sources");
  const q = enc(view.name);
  // Odroda má odborné stránky pod základným minerálom, hornina ich nemá.
  const base = view.mineral && (findById(view.mineral.parent_id) || view.mineral);
  const hasPages = !base || base.type === "mineral";
  box.innerHTML = "";

  addLink(box, "Mindat", `https://www.mindat.org/search.php?search=${q}`);
  // Webmineral má stránky len podľa anglických názvov minerálov.
  if (base && hasPages) {
    addLink(box, "Webmineral", sourceUrl("webmineral", base) || "https://webmineral.com/");
  } else if (!base) {
    addLink(box, "Webmineral (abecedný zoznam)", "https://webmineral.com/Alphabetical_Listing.shtml");
  }
  if (hasPages) {
    addLink(box, "Mineralienatlas",
      `https://www.mineralienatlas.de/lexikon/index.php/MineralData?mineral=${base ? enc(base.name) : q}`);
  }
  addLink(box, "Google Scholar", `https://scholar.google.com/scholar?q=${q}+${hasPages ? "mineral+Strunz" : "mineralogy"}`);
}

function renderOrigin(view) {
  const box = $("origin");
  box.textContent = "";

  if (view.kind === "database") {
    box.append(`Vlastná databáza MineralClass, záznam ${view.databaseId}, ` +
      `kontrola údajov ${view.mineral.verified_date || "neuvedená"}. ` +
      "Stav a zdroj sú uvedené pri každom údaji. „Overené“ znamená zhodu dvoch odborných zdrojov.");
  } else if (view.kind === "candidate") {
    box.append("Názov a opis: anglická Wikipédia, článok ");
    if (view.sourceUrl) addLink(box, `„${view.sourceTitle}“`, view.sourceUrl);
    else box.append(`„${view.sourceTitle || view.name}“`);
    box.append(". Môže ísť aj o skupinu minerálov, odrodu alebo mineraloid. Strunzovo zaradenie a vzorec aplikácia z Wikipédie nepreberá.");
  } else if (view.kind === "own") {
    box.append("Vlastný záznam v tvojej zbierke. Názov nie je potvrdený odbornou databázou.");
  } else {
    box.append("Žiadny zdroj tento názov ako minerál nepotvrdil. Aplikácia preto nezobrazuje odborné údaje.");
  }
}

const NO_DATA = "Neuvedené – spoľahlivý údaj zatiaľ nemáme.";

function renderFacts(view) {
  const strunz = $("strunz"), note = $("note"), formula = $("formula"), names = $("names");
  [strunz, note, formula, names].forEach(node => { node.textContent = ""; });
  const m = view.mineral;
  $("namesField").classList.toggle("hidden", !m);
  $("noteLabel").textContent = view.kind === "candidate"
    ? "Charakteristika (Wikipédia, v angličtine)" : "Charakteristika";

  if (!m) {
    strunz.textContent = NO_DATA;
    formula.textContent = NO_DATA;
    note.textContent = view.description || "Neuvedené.";
    return;
  }

  for (const [label, code] of [
    ["Slovensky", "sk"], ["Česky", "cs"], ["Nemecky", "de"], ["Anglicky", "en"]
  ]) {
    names.append(element("div", "", `${label}: ${(m.names?.[code] || []).join(", ") || "neuvedené"}`));
  }
  if (m.synonyms?.length) {
    names.append(element("div", "", "Synonymá a staršie názvy: " + m.synonyms.join(", ")));
  }
  appendStatus(names, m.names_info, m);

  if (m.about) {
    note.append(element("div", "", m.about.value));
    appendStatus(note, m.about, m);
  }

  const parent = findById(m.parent_id);
  if (parent) {
    const line = element("div", "", "Základný záznam: ");
    const button = element("button", "text-btn", listName(parent));
    button.type = "button";
    button.onclick = () => openMineral(parent);
    line.append(button);
    note.append(line);
  }

  // Odroda preberá odborné údaje základného minerálu, vždy s upozornením.
  if (parent?.strunz) {
    const from = `Údaj patrí základnému minerálu ${displayName(parent)}.`;
    for (const node of [strunz, formula, note]) node.append(element("div", "proof", from));
    renderMineralData(parent);
  } else if (!m.strunz && m.type !== "mineral") {
    const none = typeOf(m).message || NO_DATA;
    strunz.textContent = none;
    formula.textContent = "Neuvádza sa, nejde o samostatný minerál.";
  } else {
    renderMineralData(m);
  }
}

function renderMineralData(m) {
  const strunz = $("strunz"), note = $("note"), formula = $("formula");
  if (m.strunz?.code) {
    strunz.append(
      element("div", "", `Trieda: ${m.strunz.class} – ${m.strunz.class_name}`),
      element("div", "", `Podtrieda: ${m.strunz.subclass}` +
        (m.strunz.subclass_name ? ` – ${m.strunz.subclass_name}` : "")),
      element("div", "", (m.strunz.group_name || "").replace(/^s/, "S"))
    );
    const code = element("div", "", "Klasifikačný kód: ");
    code.append(element("strong", "", m.strunz.code), ` (${m.strunz.edition})`);
    strunz.append(code);
  } else {
    strunz.append(NO_DATA);
  }
  appendStatus(strunz, m.strunz, m);
  if (m.older_classification) {
    const old = m.older_classification;
    strunz.append(element("div", "proof",
      `Iný systém – ${old.system}: ${old.code} (${databaseSources[old.source]?.name || old.source})`));
  }

  if (m.formula?.value) {
    const value = element("div", "formula");
    appendFormula(value, m.formula.value);
    formula.append(value);
  } else {
    formula.append(NO_DATA);
  }
  appendStatus(formula, m.formula, m);

  note.append(element("div", "", "Kryštálová sústava: " + (m.crystal_system?.value || "neuvedená")));
  appendStatus(note, m.crystal_system, m);
  note.append(element("div", "", "Tvrdosť (Mohs): " + (m.hardness?.value || "neuvedená")));
  appendStatus(note, m.hardness, m);
}

function render() {
  const view = current;
  if (!view) {
    $("result").classList.add("hidden");
    return;
  }
  const record = findRecord(view);
  const user = record?.user || { name: "", strunz: "", note: "", formula: "" };

  $("result").classList.remove("hidden");
  $("kind").textContent = view.mineral ? typeOf(view.mineral).kind : KIND_LABELS[view.kind];
  $("canonical").textContent =
    view.mineral ? displayName(view.mineral) : user.name || view.name;
  $("entered").textContent = view.entered;
  renderFacts(view);
  renderOrigin(view);

  const mine = [
    user.name && "Názov: " + user.name,
    user.strunz && "Strunz: " + user.strunz,
    user.formula && "Vzorec: " + user.formula,
    user.note && "Poznámka: " + user.note,
    user.note && record.legacyNote &&
      "(Poznámka je prevzatá zo staršej verzie a môže obsahovať aj text z Wikipédie.)"
  ].filter(Boolean);
  $("mine").classList.toggle("hidden", !mine.length);
  $("mineText").textContent = mine.join("\n");

  $("editCanonical").value = user.name;
  $("editStrunz").value = user.strunz;
  $("editNote").value = user.note;
  $("editFormula").value = user.formula;

  $("saveBtn").textContent = record ? "★ Uložené"
    : view.kind === "unconfirmed" ? "☆ Uložiť ako vlastný" : "☆ Uložiť";

  sourceLinks(view);
}

function renderSaved() {
  const state = readCollection();
  const box = $("savedList");
  box.innerHTML = "";

  if (!state.ok) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Zbierku sa nepodarilo prečítať. Jej obsah sa nezmazal. Vytvor zálohu tlačidlom nižšie a potom obnov údaje zo staršej zálohy.";
    box.append(p);
  } else if (!state.records.length) {
    box.innerHTML = '<p class="muted">Zatiaľ nemáš uložené žiadne nerasty.</p>';
  }

  for (const record of state.records) {
    const row = document.createElement("div");
    row.className = "saved-item";

    const mineral = record.databaseId && findById(record.databaseId);
    const base = mineral ? listName(mineral) : record.name;
    const label = record.user.name && record.user.name !== base
      ? `${record.user.name} – ${base}` : base;

    const name = document.createElement("strong");
    name.textContent = label;

    const actions = document.createElement("div");

    const open = document.createElement("button");
    open.className = "secondary";
    open.type = "button";
    open.textContent = "Otvoriť";
    open.onclick = () => {
      lookupNumber++;
      $("candidates").classList.add("hidden");
      current = recordView(record);
      render();
      showMessage("");
      window.scrollTo({ top: 0, behavior: "smooth" });
    };

    const del = document.createElement("button");
    del.className = "secondary";
    del.type = "button";
    del.textContent = "Odstrániť";
    del.onclick = () => {
      if (!confirm(`Naozaj odstrániť „${label}“ zo zbierky vrátane poznámok?`)) return;
      if (guarded(() => {
        rememberForUndo("odstránenie záznamu " + label);
        writeCollection(records().filter(x => x.uid !== record.uid));
      })) {
        refresh();
        showMessage(`Záznam „${label}“ bol odstránený. Môžeš to vrátiť späť v časti Záloha.`);
      }
    };

    actions.append(open, " ", del);
    row.append(name, actions);
    box.append(row);
  }

  let undo = null;
  try { undo = JSON.parse(localStorage.getItem(KEY_UNDO)); } catch { /* nič */ }
  const canUndo = Array.isArray(undo?.records);
  $("undoBtn").classList.toggle("hidden", !canUndo);
  if (canUndo) $("undoBtn").textContent = "Vrátiť späť: " + text(undo.label);

  const last = localStorage.getItem(KEY_EXPORT);
  $("lastExport").textContent = last
    ? "Posledná vytvorená záloha: " + formatDate(last)
    : "Záloha ešte nebola vytvorená.";
}

function refresh() {
  renderSaved();
  if (current) render();
}

/* ---------- Ukladanie ---------- */

// Vytvorí záznam alebo doplní existujúci. Poznámky mení iba parameter user.
function saveCurrent(user = null) {
  const items = records();
  const existing = findRecord(current, items);
  const record = existing ? makeRecord(existing) : makeRecord({
    databaseId: current.databaseId,
    name: current.name,
    info: {
      kind: current.kind,
      description: current.kind === "candidate" ? current.description : "",
      sourceTitle: current.sourceTitle,
      sourceUrl: current.sourceUrl
    },
    addedAt: now()
  });

  if (!record.entered.some(x => normalizeName(x) === normalizeName(current.entered))) {
    record.entered.push(current.entered);
  }
  if (user) {
    if (user.note !== record.user.note) record.legacyNote = false;
    record.user = user;
    record.updatedAt = now();
  }

  writeCollection(existing
    ? items.map(x => x.uid === record.uid ? record : x)
    : [record, ...items]);
  current = { ...current, uid: record.uid };

  // Požiada prehliadač, aby údaje nemazal pri nedostatku miesta.
  navigator.storage?.persist?.().catch(() => {});
  return Boolean(existing);
}

/* ---------- Záloha a obnova ---------- */

function buildBackup() {
  const state = readCollection();
  return {
    type: BACKUP_TYPE,
    formatVersion: BACKUP_VERSION,
    app: "MineralClass",
    appVersion: APP_VERSION,
    exportedAt: now(),
    recordCount: state.records.length,
    collection: { schemaVersion: SCHEMA_VERSION, records: state.records },
    // Doslovné kópie pre prípad núdzovej záchrany:
    originalV1: localStorage.getItem(KEY_V1),
    unreadableCollection: state.ok ? null : state.raw
  };
}

function exportBackup() {
  const backup = buildBackup();
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const local = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString();
  a.download = "mineralclass-zaloha-" +
    local.slice(0, 19).replace("T", "-").replace(/:/g, "") + ".json";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);

  try { localStorage.setItem(KEY_EXPORT, backup.exportedAt); } catch { /* nie je dôležité */ }
  renderSaved();
  showMessage(`Záloha (počet záznamov: ${backup.recordCount}) sa sťahuje. Skontroluj, či je súbor v priečinku Stiahnuté.`);
}

function parseBackup(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw Error("Súbor nie je platný JSON.");
  }
  if (data?.type !== BACKUP_TYPE) throw Error("Súbor nie je zálohou aplikácie MineralClass.");
  if (!Number.isInteger(data.formatVersion) || data.formatVersion > BACKUP_VERSION) {
    throw Error("Záloha je z novšej verzie aplikácie. Najskôr aktualizuj aplikáciu.");
  }
  const items = data.collection?.records;
  if (data.collection?.schemaVersion !== SCHEMA_VERSION || !Array.isArray(items)) {
    throw Error("Záloha má poškodenú štruktúru.");
  }
  const valid = x => x && typeof x === "object" && !Array.isArray(x) &&
    typeof x.name === "string" && Array.isArray(x.entered);
  if (!items.every(valid) || data.recordCount !== items.length) {
    throw Error("Záloha je neúplná alebo poškodená.");
  }
  return items.map(makeRecord);
}

async function importBackup(file) {
  try {
    if (file.size > MAX_IMPORT_BYTES) throw Error("Súbor je príliš veľký.");
    const incoming = parseBackup(await file.text());
    if (!incoming.length) throw Error("Záloha neobsahuje žiadne záznamy.");

    const minerals = await loadDatabase();
    const { records: result, stats } = combine(records(), incoming, minerals);

    if (readCollection().ok && !stats.added && !stats.merged) {
      showMessage("Všetky záznamy zo zálohy už v zbierke máš. Nič sa nezmenilo.");
      return;
    }
    if (!confirm(
      `Záloha obsahuje záznamy: ${incoming.length}.\n` +
      `Pribudne: ${stats.added}\nDoplní sa: ${stats.merged}\nBez zmeny: ${stats.unchanged}\n\n` +
      "Tvoje súčasné záznamy a poznámky ostanú zachované. Pokračovať?"
    )) {
      showMessage("Obnova bola zrušená. Nič sa nezmenilo.");
      return;
    }
    rememberForUndo("obnovenie zo zálohy");
    writeCollection(result);
    refresh();
    showMessage(`Obnova dokončená. Pribudlo: ${stats.added}, doplnené: ${stats.merged}, bez zmeny: ${stats.unchanged}.`);
  } catch (error) {
    showMessage("Zálohu sa nepodarilo obnoviť: " + error.message + " Zbierka ostala bez zmeny.", true);
  }
}

function undoLast() {
  let undo = null;
  try { undo = JSON.parse(localStorage.getItem(KEY_UNDO)); } catch { /* nič */ }
  if (!Array.isArray(undo?.records)) return;
  if (!confirm(
    `Vrátiť zbierku do stavu z ${formatDate(undo.at)} (počet záznamov: ${undo.records.length})?\n` +
    "Zmeny urobené potom sa odložia a dajú sa vrátiť rovnakým tlačidlom."
  )) return;

  if (guarded(() => {
    rememberForUndo("posledné vrátenie");
    writeCollection(undo.records.map(makeRecord));
  })) {
    refresh();
    showMessage("Predchádzajúci stav zbierky je obnovený.");
  }
}

/* ---------- Ovládanie ---------- */

$("searchForm").addEventListener("submit", e => {
  e.preventDefault();
  const name = $("mineralName").value.trim();
  if (name) lookup(name);
});

$("editForm").addEventListener("submit", e => {
  e.preventDefault();
  if (!current) return;

  const user = {
    name: $("editCanonical").value.trim(),
    strunz: $("editStrunz").value.trim(),
    note: $("editNote").value.trim(),
    formula: $("editFormula").value.trim()
  };
  if (guarded(() => saveCurrent(user))) {
    refresh();
    showMessage("Tvoje údaje sú uložené v tomto zariadení.");
  }
});

$("saveBtn").addEventListener("click", () => {
  if (!current) return;
  let existed = false;
  if (guarded(() => { existed = saveCurrent(); })) {
    // Rozpísané, ešte neuložené úpravy vo formulári sa tým nesmú stratiť.
    const draft = ["editCanonical", "editStrunz", "editNote", "editFormula"]
      .map(id => [id, $(id).value]);
    refresh();
    draft.forEach(([id, value]) => { $(id).value = value; });
    showMessage(existed
      ? "Tento nerast už v zbierke máš. Tvoje poznámky ostali bez zmeny."
      : "Nerast bol uložený v tomto zariadení.");
  }
});

$("clearSaved").addEventListener("click", () => {
  const count = records().length;
  if (!count) return;
  if (!confirm(`Naozaj vymazať všetky uložené nerasty (${count}) vrátane poznámok?`)) return;
  if (guarded(() => {
    rememberForUndo("vymazanie zoznamu");
    writeCollection([]);
  })) {
    refresh();
    showMessage("Zoznam bol vymazaný. Môžeš to vrátiť späť v časti Záloha.");
  }
});

$("exportBtn").addEventListener("click", exportBackup);
$("importBtn").addEventListener("click", () => $("importFile").click());
$("importFile").addEventListener("change", async e => {
  const file = e.target.files[0];
  if (file) await importBackup(file);
  e.target.value = "";
});
$("undoBtn").addEventListener("click", undoLast);

function updateOnline() {
  $("online").textContent = navigator.onLine ? "Online" : "Offline";
}
window.addEventListener("online", updateOnline);
window.addEventListener("offline", updateOnline);
window.addEventListener("storage", renderSaved);

/* ---------- Aktualizácia aplikácie ---------- */

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || !location.protocol.startsWith("http")) return;

  try {
    const registration = await navigator.serviceWorker.register("./sw.js");
    const offer = worker => {
      if (!navigator.serviceWorker.controller) return; // prvá inštalácia
      $("updateBar").classList.remove("hidden");
      $("updateBtn").onclick = () => {
        navigator.serviceWorker.addEventListener("controllerchange", () => location.reload());
        worker.postMessage("activate-update");
      };
    };

    const watch = worker => {
      worker?.addEventListener("statechange", () => {
        if (worker.state === "installed") offer(worker);
      });
    };

    if (registration.waiting) offer(registration.waiting);
    watch(registration.installing);
    registration.addEventListener("updatefound", () => watch(registration.installing));
  } catch (error) {
    console.warn("Offline režim sa nepodarilo pripraviť:", error);
  }
}

/* ---------- Spustenie ---------- */

async function start() {
  $("version").textContent = APP_VERSION;
  updateOnline();
  registerServiceWorker();

  const minerals = await loadDatabase();
  try {
    migrateV1(minerals);
    // Záznamy, ktoré medzitým pribudli do databázy, sa priradia k minerálu.
    const state = readCollection();
    if (state.ok && minerals.length) {
      const { records: linked } = combine(state.records, [], minerals);
      if (JSON.stringify(linked) !== JSON.stringify(state.records)) {
        rememberForUndo("priradenie zbierky k novej databáze");
        writeCollection(linked);
      }
    }
  } catch (error) {
    showMessage("Pozor: " + error.message, true);
  }
  renderSaved();
  renderClasses();
}

start();
