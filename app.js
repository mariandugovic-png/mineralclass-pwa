"use strict";

/* MineralClass 1.4.1
 *
 * ULOŽENÉ ÚDAJE V ZARIADENÍ (localStorage)
 *  mineralclass-saved-v1       pôvodný zoznam zo staršej verzie. Táto verzia ho
 *                              iba číta, nikdy ho nemení ani nemaže.
 *  mineralclass-saved-v1-seen  kópia pôvodného zoznamu, ktorá už bola prevzatá
 *  mineralclass-collection-v2  aktuálna zbierka
 *  mineralclass-undo           stav zbierky pred posledným mazaním alebo importom
 *  mineralclass-last-export    dátum poslednej vytvorenej zálohy
 */

const APP_VERSION = "1.4.1";
const KEY_V1 = "mineralclass-saved-v1";
const KEY_V1_SEEN = "mineralclass-saved-v1-seen";
const KEY_V2 = "mineralclass-collection-v2";
const KEY_V2_SEEN = "mineralclass-collection-v2-seen";
const KEY = "mineralclass-collection-v3";
const KEY_TRASH = "mineralclass-trash";
const KEY_IMPORT = "mineralclass-import";
const KEY_UNDO = "mineralclass-undo";
const KEY_EXPORT = "mineralclass-last-export";
const KEY_EXPORT_FULL = "mineralclass-last-full-export";
const TRASH_DAYS = 30;

const SCHEMA_VERSION = 3;
const BACKUP_TYPE = "mineralclass-backup";
const BACKUP_VERSION = 2;
const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
const MAX_TEXT = 20000;
const WIKI_TIMEOUT_MS = 12000;
const WIKI_PREFIX = "https://en.wikipedia.org/";

const $ = id => document.getElementById(id);

let current = null;          // práve zobrazený výsledok
let mineralDatabase = null;  // odborná databáza (minerals.json)
let databaseSources = {};    // zoznam zdrojov z databázy
let photoIndex = new Map(); // ID vzorky → počet fotografií a hlavná fotografia
let lookupNumber = 0;        // aby starší pomalý výsledok neprepísal novší

/* ---------- Pomocné funkcie ---------- */

const enc = s => encodeURIComponent(String(s).trim());

const text = value =>
  typeof value === "string" ? value.slice(0, MAX_TEXT) : "";

const now = () => new Date().toISOString();

const newId = () =>
  globalThis.crypto?.randomUUID?.() ||
  "r-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);

// Písmená, ktoré sa samotným odstránením diakritiky nezmenia.
const SPECIAL_LETTERS = {
  "ł": "l", "ø": "o", "đ": "d", "æ": "ae", "œ": "oe",
  "’": "'", "‘": "'", "´": "'", "`": "'", "–": "-", "—": "-"
};

function normalizeName(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[łøđæœ’‘´`–—]/g, x => SPECIAL_LETTERS[x])
    .trim()
    .replace(/\s+/g, " ");
}

function formatDate(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("sk-SK");
}

function showMessage(msg, error = false, action = null) {
  $("message").textContent = msg;
  if (action) {
    const button = element("button", "text-btn", action.label);
    button.type = "button";
    button.onclick = action.run;
    $("message").append(" ", button);
  }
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
  mineraloid: { kind: "Mineraloid", tag: "mineraloid",
    message: "Mineraloid: prírodná látka bez pravidelnej kryštálovej stavby, preto nejde o minerál v užšom zmysle." },
  tektite: { kind: "Tektit – prírodné sklo, nie minerál", tag: "tektit",
    message: "Tektit: prírodné sklo z dopadu meteoritu. Vzorec ani Strunzov kód nemá." },
  earth: { kind: "Zemina alebo usadenina, nie minerál", tag: "zemina",
    message: "Zemina alebo usadenina, zmes viacerých zložiek. Vzorec ani Strunzov kód nemá." },
  mixture: { kind: "Zmes minerálov", tag: "zmes",
    message: "Nejde o samostatný minerál." },
  rock: { kind: "Hornina, nie minerál", tag: "hornina",
    message: "Hornina, nie minerál. Vzorec ani Strunzov kód preto nemá." },
  glass: { kind: "Prírodné sklo, nie minerál", tag: "prírodné sklo",
    message: "Prírodné sklo, nie minerál. Vzorec ani Strunzov kód preto nemá." },
  term: { kind: "Všeobecný pojem", tag: "pojem",
    message: "Všeobecný pojem, nie názov minerálu." }
};
// Druh podľa Wikipédie. Vždy ide iba o možnosť, nie o potvrdený údaj.
const NATURES = {
  mineral: "Možný minerál – nepotvrdené",
  variety: "Možná odroda minerálu – nepotvrdené",
  mineraloid: "Možný mineraloid – nepotvrdené",
  tektite: "Možný tektit – nepotvrdené",
  glass: "Možné prírodné sklo – nepotvrdené",
  earth: "Možná zemina alebo usadenina – nepotvrdené",
  rock: "Možná hornina – nepotvrdené"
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

// „Meď (minerál)“ a „Celestine (mineral)“ sú to isté ako „meď“ a „celestine“.
const withoutNote = name => String(name || "").replace(
  /\s*\((minerál|mineral|nerast|nerost|hornina|gem|gemstone|kremeň|quartz)\)\s*$/i, "");

const findAllByName = (minerals, name) =>
  minerals.filter(m => mineralNames(m).includes(normalizeName(withoutNote(name))));

// Zjednotí rozdiely v zápise medzi jazykmi: Zircon = Zirkón, Rhodochrosite = Rodochrozit,
// Coelestin = Celestín, „opál drahý“ = „drahý opál“. Zhoda sa vždy iba ponúkne.
const looseName = name => normalizeName(withoutNote(name))
  .split(/[^a-z0-9]+/)
  .filter(Boolean)
  .map(word => word
    .replace(/[ao]e/g, "e").replace(/ue/g, "u")
    .replace(/ph/g, "f").replace(/([tr])h/g, "$1").replace(/ch|c|q/g, "k").replace(/ku(?=[aeio])/g, "kv")
    .replace(/w/g, "v").replace(/y/g, "i").replace(/z/g, "s")
    .replace(/(.)\1+/g, "$1")
    .replace(/(it|in|id|ol|as)e$/, "$1").replace(/ith$/, "it"))
  .sort()
  .join(" ");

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
  const q = normalizeName(withoutNote(name));
  if (q.length < 3) return [];
  const loose = looseName(name);
  const allowed = q.length >= 7 ? 2 : q.length >= 4 ? 1 : 0;

  return minerals
    .map(mineral => {
      const names = mineralNames(mineral);
      const score = Math.min(...names.map(n =>
        looseName(n) === loose ? -1
          : n.startsWith(q) ? 0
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
      ...Object.hasOwn(NATURES, info.nature) && { nature: info.nature },
      description: text(info.description),
      sourceTitle: text(info.sourceTitle),
      // Zo zálohy sa prijme iba odkaz na Wikipédiu, nič iné.
      sourceUrl: url.startsWith(WIKI_PREFIX) ? url : ""
    },
    // Údaje konkrétnej vzorky
    no: Number.isInteger(data.no) && data.no > 0 ? data.no : null,
    locality: text(data.locality),
    acquired: text(data.acquired),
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

  for (const [field, label] of [["locality", "lokalita"], ["acquired", "dátum získania"]]) {
    if (!a[field]) merged[field] = b[field];
    else if (b[field] && b[field] !== a[field]) {
      merged.user.note = mergeText(
        merged.user.note, `Ďalšia uložená hodnota (${label}): ${b[field]}`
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

// Druh, ku ktorému vzorka patrí. Jeden druh môže mať ľubovoľne veľa vzoriek.
const speciesKey = record => record.databaseId || "name:" + normalizeName(record.name);

function sameSpecies(a, b) {
  if (a.databaseId || b.databaseId) return a.databaseId === b.databaseId;
  const names = a.entered.map(normalizeName);
  return speciesKey(a) === speciesKey(b) ||
    b.entered.some(x => names.includes(normalizeName(x)));
}

const personalData = record =>
  JSON.stringify([record.user, record.locality, record.acquired]);
const isBlank = record =>
  ![...Object.values(record.user), record.locality, record.acquired].some(x => x.trim());

// Pridá záznamy k existujúcim. Nikdy nič neodstráni.
// mode: "full" = podľa ID vzorky, "legacy" = záloha z verzií 1.1 – 1.3,
//       "v1" = pôvodný zoznam, v ktorom sa názvy jedného minerálu opakovali.
function combine(existing, incoming, minerals, mode) {
  const result = existing.map(x => linkRecord(x, minerals));
  const stats = { added: 0, merged: 0, unchanged: 0 };

  for (const item of incoming) {
    const record = linkRecord(item, minerals);
    let index = result.findIndex(x => x.uid === record.uid);

    if (index < 0 && mode !== "full") {
      const same = result.filter(x => sameSpecies(x, record));
      const target = mode === "v1" ? same[0]
        // Bez rovnakého ID sa údaje spoja iba vtedy, keď nemôžu patriť inej vzorke.
        : same.find(x => personalData(mergeRecords(x, record)) === personalData(x)) ||
          (same.length === 1 && isBlank(same[0]) && !photoIndex.has(same[0].uid) && same[0]);
      index = target ? result.indexOf(target) : -1;
    }

    if (index < 0) {
      result.push(record);
      stats.added++;
      continue;
    }
    const merged = mergeRecords(result[index], record);
    const changed = JSON.stringify(merged) !== JSON.stringify(result[index]);
    result[index] = merged;
    changed ? stats.merged++ : stats.unchanged++;
  }
  return { records: result, stats };
}

// Číslo vzorky je jedinečné v rámci druhu. Už pridelené čísla sa nemenia.
function numberSpecimens(items, trashed = []) {
  const used = new Map();
  const numbers = record => {
    const key = speciesKey(record);
    if (!used.has(key)) used.set(key, new Set());
    return used.get(key);
  };
  const result = items.map(makeRecord);
  const waiting = [];
  for (const record of result) {
    if (record.no && !numbers(record).has(record.no)) numbers(record).add(record.no);
    else waiting.push(record);
  }
  for (const record of trashed) if (record.no) numbers(record).add(record.no);
  waiting.sort((a, b) => String(a.addedAt || "").localeCompare(String(b.addedAt || "")));
  for (const record of waiting) {
    record.no = Math.max(0, ...numbers(record)) + 1;
    numbers(record).add(record.no);
  }
  return result;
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

// Kôš: [{ at, record }]. Fotografie vzorky v koši ostávajú v zariadení.
function readTrash() {
  try {
    const items = JSON.parse(localStorage.getItem(KEY_TRASH));
    return Array.isArray(items)
      ? items.filter(x => x?.record && typeof x.record === "object")
        .map(x => ({ at: text(x.at) || now(), record: makeRecord(x.record) }))
      : [];
  } catch {
    return [];
  }
}

const writeTrash = items => setItemChecked(KEY_TRASH, JSON.stringify(items));

// Jediné miesto, kde sa zapisuje zbierka. Čo z nej zmizne, ide vždy do koša.
function writeCollection(items) {
  // Nečitateľnú zbierku nikdy neprepíš bez odloženia jej pôvodného obsahu.
  const state = readCollection();
  if (!state.ok) setItemChecked(KEY + "-poskodena-" + Date.now(), state.raw);

  const trash = readTrash();
  const kept = new Set(items.map(x => x.uid));
  const removed = state.records.filter(x => !kept.has(x.uid));
  const rest = trash.filter(x => !kept.has(x.record.uid) &&
    !removed.some(y => y.uid === x.record.uid));
  const newTrash = [...removed.map(record => ({ at: now(), record })), ...rest];

  if (removed.length) writeTrash(newTrash);
  try {
    setItemChecked(KEY, JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      records: numberSpecimens(items, newTrash.map(x => x.record))
    }));
  } catch (error) {
    if (removed.length) writeTrash(trash);
    throw error;
  }
  if (!removed.length && rest.length !== trash.length) writeTrash(rest);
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

// Zbierka z verzií 1.1 – 1.3: každý záznam sa stane prvou vzorkou svojho druhu.
// Pôvodný obsah sa nemení ani nemaže, záznamy si ponechajú svoje ID.
const rawMark = raw => raw.length + "-" + crc32(new TextEncoder().encode(raw));

function unreadV2() {
  const raw = localStorage.getItem(KEY_V2);
  return raw === null || localStorage.getItem(KEY_V2_SEEN) === rawMark(raw) ? null : raw;
}

function migrateV2(minerals) {
  const raw = unreadV2();
  if (raw === null) return;

  let data = null;
  try { data = JSON.parse(raw); } catch { /* ohlási sa nižšie */ }
  if (data?.schemaVersion !== 2 || !Array.isArray(data.records)) {
    throw Error("Zbierka z predošlej verzie sa nedá prečítať. Nič sa nezmazalo; vytvor zálohu bez fotografií, obsahuje aj pôvodný obsah.");
  }
  const old = data.records.filter(x => x && typeof x === "object").map(makeRecord);

  if (localStorage.getItem(KEY) === null) {
    writeCollection(old);
  } else {
    const state = readCollection();
    if (!state.ok) return;
    writeCollection(combine(state.records, old, minerals, "legacy").records);
  }
  setItemChecked(KEY_V2_SEEN, rawMark(raw));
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

  const { records: merged } = combine(state.records, convertV1(items), minerals, "v1");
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
    nature: record.info.nature,
    description: record.info.description,
    sourceTitle: record.info.sourceTitle,
    sourceUrl: record.info.sourceUrl
  };
}

// Všetky vzorky druhu, ktorý je práve zobrazený.
function specimensOf(view, items = records()) {
  if (!view) return [];
  const byNumber = (a, b) => (a.no || 0) - (b.no || 0);
  if (view.databaseId) {
    return items.filter(x => x.databaseId === view.databaseId).sort(byNumber);
  }
  const entered = normalizeName(view.entered);
  const first = items.find(x => view.uid && x.uid === view.uid) || items.find(x => !x.databaseId && (
    x.entered.some(name => normalizeName(name) === entered) ||
    (view.kind === "candidate" && x.info.kind === "candidate" &&
      normalizeName(x.name) === normalizeName(view.name))
  ));
  return first
    ? items.filter(x => speciesKey(x) === speciesKey(first)).sort(byNumber) : [];
}

// Otvorená vzorka. Ak ich má druh viac a žiadna nie je vybraná, aplikácia neháda.
function findRecord(view, items = records()) {
  if (!view) return null;
  const byUid = view.uid && items.find(x => x.uid === view.uid);
  if (byUid) return byUid;
  const specimens = specimensOf(view, items);
  return specimens.length === 1 ? specimens[0] : null;
}

async function wikiQuery(language, parameters) {
  const url = `https://${language}.wikipedia.org/w/api.php?action=query&` +
    Object.entries({ ...parameters, format: "json", formatversion: 2, origin: "*" })
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WIKI_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw Error("HTTP " + response.status);
    const data = await response.json();
    if (data?.error || typeof data !== "object") throw Error("Neočakávaná odpoveď.");
    return data.query || {};
  } finally {
    clearTimeout(timer);
  }
}

// Nájde stránku pre zadaný názov aj po úprave písmen a presmerovaní.
function resolvePage(query, title) {
  let name = title;
  let redirected = false;
  for (const x of query.normalized || []) if (x.from === name) name = x.to;
  for (let i = 0; i < 3; i++) {
    const step = (query.redirects || []).find(x => x.from === name);
    if (!step) break;
    name = step.to;
    redirected = true;
  }
  const page = (query.pages || []).find(x => x.title === name && !x.missing && !x.invalid);
  return page ? { page, redirected } : null;
}

const ROCK_CATEGORIES = ["Igneous rocks", "Volcanic rocks", "Plutonic rocks", "Sedimentary rocks", "Metamorphic rocks"];
const EARTH_CATEGORIES = ["Types of soil", "Sediments", "Clay"];
const WIKI_CATEGORIES = [
  "Tektites", "Mineraloids", "Glass in nature", ...EARTH_CATEGORIES, ...ROCK_CATEGORIES
];

// Čo článok anglickej Wikipédie opisuje. Prázdny text = nič z oblasti nerastov.
function pageNature(page) {
  const has = names => (page.categories || [])
    .some(x => names.includes(x.title.replace(/^Category:/, "")));
  const template = name => (page.templates || []).some(x => x.title === "Template:" + name);
  const short = page.pageprops?.["wikibase-shortdesc"] || "";
  const first = text(page.extract).split(/\.\s/)[0];
  const intro = short + " " + first;
  const mineral = template("Infobox mineral");
  const rock = /\b(sedimentary|igneous|metamorphic|volcanic) rock\b|^rock (type|created|formed)\b/i;

  if (has(["Tektites"]) || /\btektites?\b/i.test(intro)) return "tektite";
  if (has(["Mineraloids"]) || /\bmineraloid\b/i.test(intro) ||
      /classified as an? mineraloid/i.test(text(page.extract)) ||
      (mineral && /\b(living|organic|resin|mollus[ck])/i.test(short))) return "mineraloid";
  if (template("Infobox rock") || (!mineral &&
      (has(["Igneous rocks", "Volcanic rocks", "Plutonic rocks"]) || rock.test(short)))) return "rock";
  if (has(["Glass in nature"]) || /\b(volcanic|natural|silica) glass\b/i.test(short)) return "glass";
  if (/\bvariet(y|ies)\b|\bform of\b/i.test(intro) && (mineral ||
      /\b(mineral|quartz|chalcedony|beryl|corundum|opal|garnet|feldspar|calcite|tourmaline)\b/i.test(short))) {
    return "variety";
  }
  if (mineral) return "mineral";
  if (has(EARTH_CATEGORIES) || /\bearthy material\b|\bnatural soil\b/i.test(intro)) return "earth";
  if (has(ROCK_CATEGORIES)) return "rock";
  return "";
}

const englishPages = titles => wikiQuery("en", {
  redirects: 1, titles: titles.join("|"),
  prop: "extracts|templates|categories|pageprops|info", inprop: "url",
  exintro: 1, explaintext: 1, exchars: 1200, exlimit: 20,
  tltemplates: "Template:Infobox mineral|Template:Infobox rock", tllimit: 500,
  clcategories: WIKI_CATEGORIES.map(x => "Category:" + x).join("|"), cllimit: 500,
  ppprop: "wikibase-shortdesc|disambiguation"
});

const isAmbiguous = page => Boolean(page.pageprops && "disambiguation" in page.pageprops);

const describePage = (page, path) => ({
  title: page.title,
  nature: isAmbiguous(page) ? "" : pageNature(page),
  extract: text(page.extract),
  url: text(page.fullurl).startsWith(WIKI_PREFIX) ? page.fullurl : "",
  path
});

const WIKI_LANGUAGES = {
  sk: { label: "slovenská", notes: ["minerál", "nerast"] },
  cs: { label: "česká", notes: ["minerál", "nerost"] },
  de: { label: "nemecká", notes: ["Mineral"] }
};

// Články s daným názvom v jednom jazyku a ich anglické náprotivky.
async function otherLanguage(language, name) {
  const { label, notes } = WIKI_LANGUAGES[language];
  const common = { prop: "langlinks|pageprops", lllang: "en", lllimit: 500, ppprop: "disambiguation" };
  const titles = [name, ...notes.map(x => `${name} (${x})`)];

  const [exact, search] = await Promise.all([
    wikiQuery(language, { ...common, redirects: 1, titles: titles.join("|") }),
    // Vyhľadávanie nájde aj názov s inou diakritikou (Zirkon → Zirkón).
    wikiQuery(language, {
      ...common, generator: "search", gsrsearch: `intitle:"${name}"`, gsrlimit: 10, gsrnamespace: 0
    })
  ]);

  const found = new Map();
  const add = (page, redirected) => {
    if (isAmbiguous(page) || found.has(page.title)) return;
    found.set(page.title, {
      local: page.title, english: page.langlinks?.[0]?.title || "",
      path: `${label} Wikipédia „${page.title}“` + (redirected ? " (presmerovanie)" : "")
    });
  };
  for (const title of titles) {
    const hit = resolvePage(exact, title);
    if (hit) add(hit.page, hit.redirected);
  }
  for (const page of search.pages || []) {
    const base = page.title.replace(/\s*\([^()]*\)$/, "");
    if (normalizeName(base) === normalizeName(name)) add(page, false);
  }
  return [...found.values()];
}

// Najprv anglická Wikipédia, potom slovenská, česká a nemecká cez jazykové prepojenia.
async function searchWikipedia(input) {
  const name = withoutNote(input).replace(/"/g, "").trim() || input;
  const variants = [name, `${name} (mineral)`, `Native ${name.toLowerCase()}`];
  const direct = await englishPages(variants);

  const exact = resolvePage(direct, name);
  for (const title of variants) {
    const hit = resolvePage(direct, title);
    if (!hit) continue;
    const item = describePage(hit.page, hit.redirected
      ? `Anglická Wikipédia presmerovala „${name}“ na článok „${hit.page.title}“. Môže ísť o iný názov, odrodu alebo širší pojem.` : "");
    if (item.nature) return { type: "found", items: [item] };
  }

  const languages = Object.keys(WIKI_LANGUAGES);
  const answers = await Promise.allSettled(languages.map(x => otherLanguage(x, name)));
  const partial = answers.some(x => x.status === "rejected");
  const links = answers.flatMap(x => x.status === "fulfilled" ? x.value : []);
  const english = [...new Set(links.map(x => x.english).filter(Boolean))].slice(0, 20);

  let items = [];
  if (english.length) {
    const pages = await englishPages(english);
    const seen = new Set();
    for (const title of english) {
      const hit = resolvePage(pages, title);
      if (!hit || seen.has(hit.page.title)) continue;
      seen.add(hit.page.title);
      const from = links.filter(x => x.english === title).map(x => x.path);
      const item = describePage(hit.page,
        `Nájdené cez jazykové prepojenie: ${from.join(", ")} → anglická „${hit.page.title}“.`);
      if (item.nature) items.push(item);
    }
  }
  if (items.length) return { type: "found", items, partial };

  const other = exact && !isAmbiguous(exact.page) ? exact.page.title : links[0]?.local;
  if (exact && isAmbiguous(exact.page) && !links.length) return { type: "ambiguous", partial };
  return other ? { type: "other", title: other, partial } : { type: "missing", partial };
}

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

  const [own, ...more] = specimensOf(plainView("own", name));
  if (own) {
    show({ ...recordView(own), entered: name, uid: more.length ? null : own.uid },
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

  showMessage("Vo vlastnej databáze sa nenašiel. Skúšam Wikipédiu v štyroch jazykoch…");

  let found;
  try {
    found = await searchWikipedia(name);
  } catch (error) {
    console.warn("Wikipédia:", error);
    show(plainView("unconfirmed", name), navigator.onLine
      ? "Wikipédia teraz neodpovedá, názov sa preto nepodarilo overiť. Skús to neskôr."
      : "Pripojenie sa prerušilo, názov sa preto nepodarilo overiť. Skús to po pripojení na internet.", true);
    return;
  }
  if (number !== lookupNumber) return;

  const candidateView = item => plainView("candidate", name, {
    name: item.title,
    nature: item.nature,
    description: item.extract,
    sourceTitle: item.title,
    sourceUrl: item.url,
    path: item.path
  });
  const candidateMessage = item =>
    `${NATURES[item.nature]}. ${item.path} Údaj je iba z Wikipédie, nie je v našej databáze a treba ho overiť v odbornom zdroji.`
      .replace(". .", ".").replace(/ {2,}/g, " ");

  if (found.type === "found") {
    // Články o nerastoch, ktoré v databáze máme (napr. ľudový alebo cudzojazyčný názov).
    const known = [];
    const extra = [];
    for (const item of found.items) {
      const mineral = findByName(minerals, item.title);
      if (mineral) {
        if (!known.includes(mineral)) known.push(mineral);
      } else extra.push(item);
    }
    if (known.length || extra.length > 1) {
      showCandidates(known, name, false, extra.map(item => ({
        label: `${item.title} – ${NATURES[item.nature].toLowerCase()}`,
        run: () => {
          $("candidates").classList.add("hidden");
          show(candidateView(item), candidateMessage(item));
        }
      })));
      showMessage(extra.length || known.length > 1
        ? `Názvu „${name}“ podľa Wikipédie zodpovedá viac nerastov. Vyber správny.`
        : `Wikipédia pod názvom „${name}“ vedie článok „${found.items[0].title}“. Môže ísť o iný názov alebo odrodu tohto nerastu:`);
      return;
    }
    show(candidateView(extra[0]), candidateMessage(extra[0]));
    return;
  }

  const partial = found.partial
    ? " Niektoré jazykové verzie Wikipédie neodpovedali, skús to neskôr znova." : "";
  if (found.type === "ambiguous") {
    show(plainView("unconfirmed", name),
      `Názov „${name}“ má viac významov, nerast sa preto neurčil. Skús presnejší názov.` + partial, true);
  } else if (found.type === "other") {
    show(plainView("unconfirmed", name),
      `Nerast „${name}“ sa nenašiel. Wikipédia pod týmto názvom vedie článok „${found.title}“, ktorý neoznačuje ako minerál, sklo, horninu ani zeminu.` + partial, true);
  } else {
    show(plainView("unconfirmed", name),
      `Nerast „${name}“ sa nenašiel v slovenskej, českej, nemeckej ani anglickej Wikipédii. Skontroluj pravopis.` + partial, true);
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

function showCandidates(minerals, name, offerOnline = true, extra = []) {
  const box = $("candidateList");
  box.innerHTML = "";

  for (const mineral of minerals) {
    const button = element("button", "secondary", listName(mineral));
    button.type = "button";
    button.onclick = () => openMineral(mineral, name);
    box.append(button);
  }
  for (const item of extra) {
    const button = element("button", "secondary", item.label);
    button.type = "button";
    button.onclick = item.run;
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
  const hasPages = !base || ["mineral", "mineraloid"].includes(base.type) && Boolean(base.strunz);
  box.innerHTML = "";

  const mindatId = /^\d+$/.test(view.mineral?.mindat_id || "") && view.mineral.mindat_id;
  addLink(box, "Mindat", mindatId ? `https://www.mindat.org/min-${mindatId}.html`
    : `https://www.mindat.org/search.php?search=${q}`);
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
    box.append(`. ${view.path || ""} Zaradenie je iba odhad podľa Wikipédie. Strunzovo zaradenie a vzorec aplikácia z Wikipédie nepreberá.`);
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
  const specimens = specimensOf(view);
  const user = record?.user || { name: "", strunz: "", note: "", formula: "" };

  $("result").classList.remove("hidden");
  $("kind").textContent = view.mineral ? typeOf(view.mineral).kind : view.kind === "candidate" && NATURES[view.nature] || KIND_LABELS[view.kind];
  $("canonical").textContent =
    view.mineral ? displayName(view.mineral) : user.name || view.name;
  $("entered").textContent = view.entered;
  renderFacts(view);
  renderOrigin(view);

  renderSpecimens(record, specimens);
  const mine = [
    record?.locality && "Lokalita: " + record.locality,
    record?.acquired && "Dátum získania: " + record.acquired,
    record?.addedAt && "Pridané do zbierky: " + formatDate(record.addedAt),
    user.name && "Názov: " + user.name,
    user.strunz && "Strunz: " + user.strunz,
    user.formula && "Vzorec: " + user.formula,
    user.note && "Poznámka: " + user.note,
    user.note && record.legacyNote &&
      "(Poznámka je prevzatá zo staršej verzie a môže obsahovať aj text z Wikipédie.)"
  ].filter(Boolean);
  $("mine").classList.toggle("hidden", !mine.length);
  $("mineText").textContent = mine.join("\n");

  $("editLocality").value = record?.locality || "";
  $("editAcquired").value = record?.acquired || "";
  $("editCanonical").value = user.name;
  $("editStrunz").value = user.strunz;
  $("editNote").value = user.note;
  $("editFormula").value = user.formula;

  $("saveBtn").textContent = specimens.length ? "★ Uložené"
    : view.kind === "unconfirmed" ? "☆ Uložiť ako vlastný" : "☆ Uložiť";

  sourceLinks(view);
}

// Vzorky zobrazeného druhu a údaje vybranej vzorky.
function renderSpecimens(record, specimens) {
  $("specimenBlock").classList.toggle("hidden", !specimens.length);
  $("specimenDetail").classList.toggle("hidden", !record);
  // Formulár patrí k vybranej vzorke; pri neuloženom nálezu je na konci.
  (record ? $("specimenDetail") : $("result")).append($("editDetails"));
  $("editDetails").classList.toggle("hidden", !record && specimens.length > 0);
  if (!specimens.length) return;

  $("specimenCount").textContent = specimens.length;
  $("specimenHint").classList.toggle("hidden", Boolean(record));
  const tabs = $("specimenTabs");
  tabs.innerHTML = "";
  if (specimens.length > 1) {
    for (const x of specimens) {
      const button = element("button", x.uid === record?.uid ? "" : "secondary",
        `Vzorka ${x.no}` + (x.locality ? ` · ${x.locality}` : ""));
      button.type = "button";
      button.setAttribute("aria-pressed", String(x.uid === record?.uid));
      button.onclick = () => openRecord(x);
      tabs.append(button);
    }
  }
  if (record) {
    $("specimenTitle").textContent = `Vzorka ${record.no}`;
    renderGallery(record.uid);
  }
}

function openRecord(record) {
  lookupNumber++;
  $("candidates").classList.add("hidden");
  current = recordView(record);
  render();
  showMessage("");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function recordLabel(record) {
  const mineral = record.databaseId && findById(record.databaseId);
  const base = mineral ? listName(mineral) : record.name;
  return record.user.name && record.user.name !== base
    ? `${record.user.name} – ${base}` : base;
}

function deleteRecord(record, label) {
  const photos = photoIndex.get(record.uid)?.count || 0;
  if (!confirm(`Naozaj odstrániť „${label}“ zo zbierky vrátane poznámok?` +
    (photos ? `\n\nOdstránia sa aj fotografie tejto vzorky (počet: ${photos}).` : "") +
    `\n\n${TRASH_DAYS} dní sa dá všetko obnoviť z koša.`)) return;
  if (guarded(() => {
    rememberForUndo("odstránenie záznamu " + label);
    writeCollection(records().filter(x => x.uid !== record.uid));
  })) {
    refresh();
    showMessage(`Vzorka „${label}“ je v koši.`, false,
      { label: "Vrátiť späť", run: () => restoreRecord(record.uid) });
  }
}

function savedRow(record, label, title) {
  const row = element("div", "saved-item");
  row.dataset.uid = record.uid;

  const name = element("div", "saved-name");
  name.append(element("strong", "", title));
  if (record.locality) name.append(element("span", "muted", record.locality));

  const actions = element("div", "saved-actions");
  const open = element("button", "secondary", "Otvoriť");
  open.type = "button";
  open.onclick = () => openRecord(record);
  const del = element("button", "secondary", "Odstrániť");
  del.type = "button";
  del.onclick = () => deleteRecord(record, label);

  actions.append(open, " ", del);
  row.append(name, actions);
  return row;
}

function renderSaved() {
  const state = readCollection();
  const box = $("savedList");
  box.innerHTML = "";

  if (!state.ok) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Zbierku sa nepodarilo prečítať. Jej obsah sa nezmazal. Vytvor zálohu bez fotografií tlačidlom nižšie a potom obnov údaje zo staršej zálohy.";
    box.append(p);
  } else if (!state.records.length) {
    box.innerHTML = '<p class="muted">Zatiaľ nemáš uložené žiadne nerasty.</p>';
  }

  // Vzorky jedného druhu sú pri sebe.
  const species = new Map();
  for (const record of state.records) {
    const key = speciesKey(record);
    if (!species.has(key)) species.set(key, []);
    species.get(key).push(record);
  }
  for (const items of species.values()) {
    if (items.length === 1) {
      const label = recordLabel(items[0]);
      box.append(savedRow(items[0], label, label));
      continue;
    }
    const mineral = items[0].databaseId && findById(items[0].databaseId);
    const base = mineral ? listName(mineral) : items[0].name;
    const group = element("div", "species-group");
    group.append(element("p", "hint", `${base} – počet vzoriek: ${items.length}`));
    items.sort((a, b) => (a.no || 0) - (b.no || 0));
    for (const record of items) {
      const own = record.user.name && record.user.name !== base ? ` – ${record.user.name}` : "";
      group.append(savedRow(record, `${base}, vzorka ${record.no}`, `Vzorka ${record.no}${own}`));
    }
    box.append(group);
  }
  $("savedCount").textContent = state.records.length
    ? `Druhov: ${species.size}, vzoriek: ${state.records.length}` : "";
  refreshPhotos();

  let undo = null;
  try { undo = JSON.parse(localStorage.getItem(KEY_UNDO)); } catch { /* nič */ }
  const canUndo = Array.isArray(undo?.records);
  $("undoBtn").classList.toggle("hidden", !canUndo);
  if (canUndo) $("undoBtn").textContent = "Vrátiť späť: " + text(undo.label);

  const last = localStorage.getItem(KEY_EXPORT);
  $("lastExport").textContent = last
    ? "Posledná záloha bez fotografií: " + formatDate(last)
    : "Záloha bez fotografií ešte nebola vytvorená.";
  const full = localStorage.getItem(KEY_EXPORT_FULL);
  $("lastFullExport").textContent = full
    ? "Posledná kompletná záloha: " + formatDate(full)
    : "Kompletná záloha ešte nebola vytvorená.";
}

function refresh() {
  renderSaved();
  if (current) render();
}

/* ---------- Ukladanie ---------- */

// Vytvorí záznam alebo doplní existujúci. Poznámky mení iba parameter user.
function saveCurrent(user = null, place = null) {
  const items = records();
  const existing = findRecord(current, items);
  const record = existing ? makeRecord(existing) : makeRecord({
    databaseId: current.databaseId,
    name: current.name,
    info: {
      kind: current.kind,
      nature: current.nature,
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
    Object.assign(record, place);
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

// Ďalšia samostatná vzorka toho istého druhu: nové ID, prázdne vlastné údaje.
function addSpecimen() {
  const items = records();
  const sample = specimensOf(current, items)[0];
  if (!sample) return;
  const record = makeRecord({
    databaseId: sample.databaseId, name: sample.name, entered: sample.entered,
    info: sample.info, addedAt: now()
  });
  if (!guarded(() => writeCollection([record, ...items]))) return;
  current = { ...current, uid: record.uid };
  refresh();
  $("editDetails").open = true;
  showMessage(`Pridaná vzorka ${findRecord(current).no}. Doplň jej lokalitu, dátum získania a fotografie.`);
}

/* ---------- Záloha a obnova ---------- */

function buildBackup() {
  const state = readCollection();
  return {
    type: BACKUP_TYPE,
    contents: "Iba textové údaje, bez fotografií.",
    photosIncluded: false,
    photoCount: state.records.reduce((sum, x) => sum + (photoIndex.get(x.uid)?.count || 0), 0),
    formatVersion: BACKUP_VERSION,
    app: "MineralClass",
    appVersion: APP_VERSION,
    exportedAt: now(),
    recordCount: state.records.length,
    collection: { schemaVersion: SCHEMA_VERSION, records: state.records },
    // Doslovné kópie pre prípad núdzovej záchrany:
    originalV1: localStorage.getItem(KEY_V1),
    unreadableCollection: state.ok ? unreadV2() : state.raw
  };
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10 * 60000);
}

function backupName(kind, extension) {
  const local = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString();
  return `mineralclass-${kind}-` +
    local.slice(0, 19).replace("T", "-").replace(/:/g, "") + "." + extension;
}

function exportBackup() {
  const backup = buildBackup();
  download(new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }),
    backupName("zaloha-bez-fotografii", "json"));

  try { localStorage.setItem(KEY_EXPORT, backup.exportedAt); } catch { /* nie je dôležité */ }
  renderSaved();
  showMessage(`Záloha bez fotografií (počet záznamov: ${backup.recordCount}) sa sťahuje. ` +
    (backup.photoCount
      ? `Fotografie (${backup.photoCount}) v nej NIE SÚ, na tie použi kompletnú zálohu ZIP. ` : "") +
    "Skontroluj, či je súbor v priečinku Stiahnuté.");
}

function parseBackup(raw, fromZip = false) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw Error("Súbor nie je platný JSON.");
  }
  if (data?.photosIncluded === true && !fromZip) {
    throw Error("Toto je iba časť kompletnej zálohy. Vyber celý súbor ZIP.");
  }
  if (data?.type !== BACKUP_TYPE) throw Error("Súbor nie je zálohou aplikácie MineralClass.");
  if (!Number.isInteger(data.formatVersion) || data.formatVersion > BACKUP_VERSION) {
    throw Error("Záloha je z novšej verzie aplikácie. Najskôr aktualizuj aplikáciu.");
  }
  const items = data.collection?.records;
  if (data.collection?.schemaVersion !== (data.formatVersion === 1 ? 2 : SCHEMA_VERSION) || !Array.isArray(items)) {
    throw Error("Záloha má poškodenú štruktúru.");
  }
  const valid = x => x && typeof x === "object" && !Array.isArray(x) &&
    typeof x.name === "string" && Array.isArray(x.entered);
  if (!items.every(valid) || data.recordCount !== items.length) {
    throw Error("Záloha je neúplná alebo poškodená.");
  }
  const list = items.map(makeRecord);
  if (new Set(list.map(x => x.uid)).size !== list.length) {
    throw Error("Záloha obsahuje dve vzorky s rovnakým ID.");
  }
  return { records: list, data, mode: data.formatVersion === 1 ? "legacy" : "full" };
}

async function importBackup(file) {
  try {
    const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    if (head[0] === 0x50 && head[1] === 0x4b) {
      await importFull(file);
      return;
    }
    if (file.size > MAX_IMPORT_BYTES) throw Error("Súbor je príliš veľký.");
    const { records: incoming, data, mode } = parseBackup(await file.text());
    if (!incoming.length) throw Error("Záloha neobsahuje žiadne záznamy.");

    const minerals = await loadDatabase();
    const { records: result, stats } = combine(records(), incoming, minerals, mode);
    const noPhotos = data.photoCount
      ? ` Táto záloha je bez fotografií; pri jej vytvorení ich bolo ${data.photoCount}.` : "";

    if (readCollection().ok && !stats.added && !stats.merged) {
      showMessage("Všetky záznamy zo zálohy už v zbierke máš. Nič sa nezmenilo." + noPhotos);
      return;
    }
    if (!confirm(importQuestion(incoming, stats) + noPhotos)) {
      showMessage("Obnova bola zrušená. Nič sa nezmenilo.");
      return;
    }
    rememberForUndo("obnovenie zo zálohy");
    writeCollection(result);
    refresh();
    showMessage(`Obnova dokončená. Pribudlo: ${stats.added}, doplnené: ${stats.merged}, bez zmeny: ${stats.unchanged}.${noPhotos}`);
  } catch (error) {
    showMessage("Zálohu sa nepodarilo obnoviť: " + error.message + " Zbierka ostala bez zmeny.", true);
  }
}

const importQuestion = (incoming, stats) =>
  `Záloha obsahuje vzorky: ${incoming.length}.\n` +
  `Pribudne: ${stats.added}\nDoplní sa: ${stats.merged}\nBez zmeny: ${stats.unchanged}\n\n` +
  "Tvoje súčasné záznamy a poznámky ostanú zachované. Pokračovať?";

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

  const place = {
    locality: $("editLocality").value.trim(),
    acquired: $("editAcquired").value.trim()
  };
  const user = {
    name: $("editCanonical").value.trim(),
    strunz: $("editStrunz").value.trim(),
    note: $("editNote").value.trim(),
    formula: $("editFormula").value.trim()
  };
  if (guarded(() => saveCurrent(user, place))) {
    refresh();
    showMessage("Tvoje údaje sú uložené v tomto zariadení.");
  }
});

$("saveBtn").addEventListener("click", () => {
  if (!current) return;
  const specimens = specimensOf(current);
  if (specimens.length > 1) {
    showMessage(`Tento nerast už v zbierke máš, počet vzoriek: ${specimens.length}. Nič sa nezmenilo.`);
    return;
  }
  let existed = false;
  if (guarded(() => { existed = saveCurrent(); })) {
    // Rozpísané, ešte neuložené úpravy vo formulári sa tým nesmú stratiť.
    const draft = ["editLocality", "editAcquired", "editCanonical", "editStrunz", "editNote", "editFormula"]
      .map(id => [id, $(id).value]);
    refresh();
    draft.forEach(([id, value]) => { $(id).value = value; });
    showMessage(existed
      ? "Tento nerast už v zbierke máš. Tvoje poznámky ostali bez zmeny. Ďalší kus pridáš tlačidlom „+ Pridať ďalšiu vzorku“."
      : "Nerast bol uložený v tomto zariadení.");
  }
});

$("clearSaved").addEventListener("click", () => {
  const count = records().length;
  if (!count) return;
  if (!confirm(`Naozaj vymazať všetky uložené nerasty (${count}) vrátane poznámok a fotografií?\n\n${TRASH_DAYS} dní sa dajú obnoviť z koša.`)) return;
  if (guarded(() => {
    rememberForUndo("vymazanie zoznamu");
    writeCollection([]);
  })) {
    refresh();
    showMessage("Zoznam bol vymazaný. Vzorky aj fotografie sú v koši, môžeš to vrátiť späť v časti Záloha.");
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
$("addSpecimen").addEventListener("click", addSpecimen);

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
  await loadPhotoIndex();
  const problems = [];
  const attempt = step => {
    try { step(); } catch (error) { problems.push(error.message); }
  };
  attempt(() => migrateV2(minerals));
  attempt(() => migrateV1(minerals));
  attempt(() => {
    // Záznamy, ktoré medzitým pribudli do databázy, sa priradia k minerálu.
    // Každý ostáva samostatnou vzorkou, nič sa nezlučuje.
    const state = readCollection();
    if (!state.ok || !minerals.length) return;
    const linked = state.records.map(x => linkRecord(x, minerals));
    if (JSON.stringify(linked) === JSON.stringify(state.records)) return;
    rememberForUndo("priradenie zbierky k novej databáze");
    writeCollection(linked);
  });
  if (problems.length) showMessage("Pozor: " + problems.join(" "), true);
  await finishPhotoWork();
  renderSaved();
  renderClasses();
}

/* ---------- Fotografie vzoriek ---------- */

// Ponúkne sa iba na zariadeniach s dotykom; na počítači stačí výber súboru.
if (matchMedia("(pointer: coarse)").matches) $("takePhoto").classList.remove("hidden");

async function loadPhotoIndex() {
  try {
    const photos = await allPhotos();
    const index = new Map();
    for (const photo of photos.sort(byOrder)) {
      if (photo.deletedAt) continue;
      const item = index.get(photo.recordUid) || { count: 0, mainId: photo.id };
      item.count++;
      if (photo.isMain) item.mainId = photo.id;
      index.set(photo.recordUid, item);
    }
    photoIndex = index;
    return photos;
  } catch (error) {
    console.warn("Fotografie:", error);
    return null;
  }
}

// Adresy obrázkov sa pri každom prekreslení uvoľnia, aby nezaberali pamäť.
const photoUrls = { list: [], gallery: [], viewer: [], trash: [] };

function freeUrls(group) {
  photoUrls[group].forEach(url => URL.revokeObjectURL(url));
  photoUrls[group] = [];
}

async function photoUrl(store, id, group) {
  const file = await readPhotoFile(store, id);
  if (!file) return "";
  const url = URL.createObjectURL(new Blob([file.data], { type: "image/jpeg" }));
  photoUrls[group].push(url);
  return url;
}

function photoImage(url, label) {
  const image = document.createElement("img");
  image.alt = label;
  image.src = url;
  return image;
}

const megabytes = bytes =>
  (bytes / 1048576).toLocaleString("sk-SK", { maximumFractionDigits: 1 }) + " MB";

let photoRefresh = 0;

// Náhľady v zbierke, kôš a údaj o obsadenom mieste.
async function refreshPhotos() {
  const number = ++photoRefresh;
  const photos = await loadPhotoIndex();
  if (number !== photoRefresh) return;
  if (!photos) {
    $("storageInfo").textContent = "Fotografie sa v tomto prehliadači nedajú ukladať alebo načítať.";
    return;
  }

  freeUrls("list");
  for (const row of $("savedList").querySelectorAll(".saved-item")) {
    const item = photoIndex.get(row.dataset.uid);
    if (!item) continue;
    const url = await photoUrl("thumbs", item.mainId, "list").catch(() => "");
    if (number !== photoRefresh) return;
    row.querySelector("img")?.remove();
    if (url) row.prepend(photoImage(url, ""));
  }

  await renderTrash(photos, number);
  if (number !== photoRefresh) return;

  const active = photos.filter(x => !x.deletedAt);
  const used = photos.reduce((sum, x) => sum + x.size + (x.originalSize || 0), 0);
  let line = `Fotografie: ${active.length}` + (used ? `, spolu ${megabytes(used)} vrátane koša` : "");
  try {
    const { quota, usage } = await navigator.storage.estimate();
    if (quota) line += `. Voľné miesto pre aplikáciu: približne ${megabytes(quota - usage)}`;
  } catch { /* údaj nie je dostupný */ }
  $("storageInfo").textContent = line + ".";
}

let galleryNumber = 0;

async function renderGallery(uid) {
  const number = ++galleryNumber;
  const box = $("photoGallery");
  if (box.dataset.uid !== uid) box.innerHTML = "";

  const nodes = [];
  const urls = photoUrls.gallery;
  photoUrls.gallery = [];
  try {
    const photos = await photosOf(uid);
    if (number !== galleryNumber) return;
    if (!photos.length) {
      nodes.push(element("p", "muted", "K tejto vzorke zatiaľ nie je pridaná fotografia."));
    }

    const main = photos.find(x => x.isMain);
    const row = element("div", "photo-row");
    for (const photo of main ? [main, ...photos.filter(x => photos.length > 1)] : []) {
      const large = !nodes.length;
      const url = await photoUrl(large ? "images" : "thumbs", photo.id, "gallery");
      if (number !== galleryNumber) return;
      const button = element("button", large ? "photo-main" : "photo-thumb");
      button.type = "button";
      const label = photo.description || (photo.isMain ? "Hlavná fotografia" : "Fotografia vzorky");
      button.setAttribute("aria-label", "Zväčšiť: " + label);
      button.append(photoImage(url, label));
      if (!large && photo.isMain) button.append(element("span", "photo-star", "★"));
      button.onclick = () => openViewer(uid, photo.id);
      if (large) {
        nodes.push(button);
        if (photo.description) nodes.push(element("p", "hint", photo.description));
      } else row.append(button);
    }
    if (row.childElementCount) nodes.push(row);
  } catch (error) {
    if (number !== galleryNumber) return;
    nodes.push(element("p", "muted", "Fotografie sa nepodarilo načítať: " + error.message));
  }
  box.dataset.uid = uid;
  box.replaceChildren(...nodes);
  urls.forEach(url => URL.revokeObjectURL(url));
}

const openGallery = () => {
  const record = findRecord(current);
  if (record) renderGallery(record.uid);
};

/* ---------- Pridávanie ---------- */

let photoTarget = null; // ID vzorky, pre ktorú sa fotografie vyberajú
let busy = false;

function setBusy(value) {
  busy = value;
  for (const id of ["addPhoto", "takePhoto", "fullExportBtn", "exportBtn", "importBtn"]) {
    $(id).disabled = value;
  }
}

const STORAGE_FULL = "V zariadení nie je dosť voľného miesta.";

async function addPhotos(files, uid, keepOriginal) {
  if (busy || !files.length) return;
  setBusy(true);
  navigator.storage?.persist?.().catch(() => {});

  let saved = 0;
  const problems = [];
  try {
    for (const [index, file] of files.entries()) {
      showMessage(`Spracúvam fotografiu ${index + 1} z ${files.length}…`);
      try {
        const { files: data, info } = await preparePhoto(file, keepOriginal);
        // Vzorku mohol používateľ medzitým odstrániť.
        if (!records().some(x => x.uid === uid)) throw Error("Vzorka už v zbierke nie je.");
        await savePhoto({
          id: newId(), recordUid: uid,
          fileName: text(file.name) || "fotografia", description: "",
          addedAt: now(), deletedAt: null, pending: null, ...info
        }, data);
        saved++;
      } catch (error) {
        console.warn("Fotografia:", error);
        if (isStorageFull(error)) {
          problems.push(STORAGE_FULL + " Ďalšie fotografie sa neuložili. Už uložené ostali zachované. Vytvor kompletnú zálohu a uvoľni miesto.");
          break;
        }
        problems.push(`„${file.name}“: ${error.message}`);
      }
    }
  } finally {
    setBusy(false);
    $("keepOriginal").checked = false;
  }
  openGallery();
  refreshPhotos();
  showMessage(`Uložené fotografie: ${saved} z ${files.length}. ${problems.join(" ")}`.trim(), problems.length > 0);
}

for (const [button, input] of [["addPhoto", "photoFiles"], ["takePhoto", "photoCamera"]]) {
  $(button).addEventListener("click", () => {
    photoTarget = findRecord(current)?.uid || null;
    if (photoTarget) $(input).click();
  });
  $(input).addEventListener("change", async e => {
    const files = [...e.target.files];
    e.target.value = "";
    if (photoTarget) await addPhotos(files, photoTarget, $("keepOriginal").checked);
  });
}

/* ---------- Zväčšené zobrazenie a úpravy ---------- */

const viewer = { uid: null, id: null, photos: [], number: 0 };
const viewed = () => viewer.photos.find(x => x.id === viewer.id);

async function openViewer(uid, id) {
  viewer.uid = uid;
  viewer.photos = await photosOf(uid);
  if (!$("viewer").open) $("viewer").showModal();
  await showPhoto(id);
}

async function showPhoto(id) {
  const number = ++viewer.number;
  viewer.id = id;
  const photo = viewed();
  if (!photo) {
    $("viewer").close();
    return;
  }
  const index = viewer.photos.indexOf(photo);
  const single = viewer.photos.length < 2;

  $("viewerCount").textContent = `${index + 1} / ${viewer.photos.length}` + (photo.isMain ? " · ★ hlavná" : "");
  $("viewerPrev").classList.toggle("hidden", single);
  $("viewerNext").classList.toggle("hidden", single);
  $("viewerText").value = photo.description;
  $("viewerMain").disabled = photo.isMain;
  $("viewerEarlier").disabled = index === 0;
  $("viewerLater").disabled = index === viewer.photos.length - 1;
  $("viewerOriginal").classList.toggle("hidden", !photo.originalSize);
  $("viewerNoOriginal").classList.toggle("hidden", !photo.originalSize);
  $("viewerInfo").textContent =
    `${photo.fileName} · pridané ${formatDate(photo.addedAt)} · JPEG ${photo.width} × ${photo.height}, ${megabytes(photo.size)}` +
    (photo.originalSize ? ` · uložený aj originál ${megabytes(photo.originalSize)}` : "");

  const old = photoUrls.viewer;
  photoUrls.viewer = [];
  const url = await photoUrl("images", id, "viewer").catch(() => "");
  if (number !== viewer.number) return;
  const stage = $("viewerStage");
  stage.classList.remove("zoomed");
  stage.replaceChildren(url ? photoImage(url, photo.description || photo.fileName)
    : element("p", "", "Fotografiu sa nepodarilo načítať."));
  old.forEach(x => URL.revokeObjectURL(x));
}

function stepPhoto(step) {
  const count = viewer.photos.length;
  if (count < 2) return;
  saveDescription();
  const index = viewer.photos.indexOf(viewed());
  showPhoto(viewer.photos[(index + step + count) % count].id);
}

// Vykoná zmenu, znova načíta galériu a ohlási chybu priamo v okne.
async function changeViewed(change, nextId = viewer.id) {
  try {
    await changePhotos(viewer.uid, change);
    viewer.photos = await photosOf(viewer.uid);
    await showPhoto(nextId);
    openGallery();
    refreshPhotos();
    return true;
  } catch (error) {
    $("viewerInfo").textContent = "Zmena sa neuložila: " +
      (isStorageFull(error) ? STORAGE_FULL : error.message);
    return false;
  }
}

async function saveDescription() {
  const photo = viewed();
  const value = $("viewerText").value.trim().slice(0, 300);
  if (!photo || value === photo.description) return;
  photo.description = value;
  try {
    await changePhotos(viewer.uid, items => {
      const item = items.find(x => x.id === photo.id);
      if (item) item.description = value;
    });
    openGallery();
  } catch (error) {
    showMessage("Popis fotografie sa neuložil: " + error.message, true);
  }
}

const movePhoto = step => changeViewed(items => {
  const active = items.filter(x => !x.deletedAt && !x.pending).sort(byOrder);
  const index = active.findIndex(x => x.id === viewer.id);
  const other = active[index + step];
  if (other) [active[index].order, other.order] = [other.order, active[index].order];
});

$("viewerText").addEventListener("change", saveDescription);
$("viewerPrev").addEventListener("click", () => stepPhoto(-1));
$("viewerNext").addEventListener("click", () => stepPhoto(1));
$("viewerEarlier").addEventListener("click", () => movePhoto(-1));
$("viewerLater").addEventListener("click", () => movePhoto(1));
$("viewerClose").addEventListener("click", () => $("viewer").close());
$("viewerMain").addEventListener("click", () => {
  const id = viewer.id;
  changeViewed(items => items.forEach(x => { x.isMain = x.id === id; }));
});
$("viewerDelete").addEventListener("click", async () => {
  const id = viewer.id;
  const uid = viewer.uid;
  if (!confirm(`Odstrániť túto fotografiu? Vzorka v zbierke ostane.\n\n${TRASH_DAYS} dní sa dá fotografia obnoviť z koša.`)) return;
  const index = viewer.photos.indexOf(viewed());
  const next = (viewer.photos[index + 1] || viewer.photos[index - 1])?.id;
  if (await changeViewed(items => {
    const item = items.find(x => x.id === id);
    if (item) item.deletedAt = now();
  }, next)) {
    showMessage("Fotografia je v koši.", false,
      { label: "Vrátiť späť", run: () => restorePhoto(uid, id) });
  }
});
$("viewerOriginal").addEventListener("click", async () => {
  const photo = viewed();
  const file = await readPhotoFile("originals", photo.id).catch(() => null);
  if (file) download(new Blob([file.data], { type: file.type }), photo.fileName);
  else $("viewerInfo").textContent = "Originál sa nepodarilo načítať.";
});
$("viewerNoOriginal").addEventListener("click", async () => {
  const id = viewer.id;
  if (!confirm("Natrvalo odstrániť originál? Zmenšená fotografia bez údajov o polohe ostane.")) return;
  try {
    await changePhotos(viewer.uid, items => {
      const item = items.find(x => x.id === id);
      if (item) Object.assign(item, { originalSize: 0, originalType: "" });
    }, tx => tx.objectStore("originals").delete(id));
    viewer.photos = await photosOf(viewer.uid);
    await showPhoto(id);
    refreshPhotos();
  } catch (error) {
    $("viewerInfo").textContent = "Originál sa nepodarilo odstrániť: " + error.message;
  }
});

$("viewer").addEventListener("close", () => {
  saveDescription();
  viewer.number++;
  $("viewerStage").replaceChildren();
  freeUrls("viewer");
});
$("viewer").addEventListener("keydown", e => {
  if (e.target === $("viewerText")) return;
  if (e.key === "ArrowLeft") stepPhoto(-1);
  if (e.key === "ArrowRight") stepPhoto(1);
});

// Ťuknutie priblíži zvolené miesto, potiahnutie do strany prepne fotografiu.
$("viewerStage").addEventListener("click", e => {
  const stage = $("viewerStage");
  const image = stage.querySelector("img");
  if (!image) return;
  const box = image.getBoundingClientRect();
  const x = (e.clientX - box.left) / box.width;
  const y = (e.clientY - box.top) / box.height;
  if (stage.classList.toggle("zoomed")) {
    stage.scrollLeft = x * image.clientWidth - stage.clientWidth / 2;
    stage.scrollTop = y * image.clientHeight - stage.clientHeight / 2;
  }
});
let swipe = null;
$("viewerStage").addEventListener("touchstart", e => {
  swipe = e.touches.length === 1 && !$("viewerStage").classList.contains("zoomed") &&
    (visualViewport?.scale || 1) < 1.05 ? e.touches[0] : null;
}, { passive: true });
$("viewerStage").addEventListener("touchend", e => {
  if (!swipe) return;
  const dx = e.changedTouches[0].clientX - swipe.clientX;
  const dy = e.changedTouches[0].clientY - swipe.clientY;
  swipe = null;
  if (Math.abs(dx) > 50 && Math.abs(dx) > 2 * Math.abs(dy)) stepPhoto(dx < 0 ? 1 : -1);
}, { passive: true });

/* ---------- Kôš ---------- */

const daysLeft = at =>
  Math.ceil((new Date(at).getTime() + TRASH_DAYS * 86400000 - Date.now()) / 86400000);
const isExpired = at => daysLeft(at) <= 0;

async function renderTrash(photos, number) {
  const box = $("trashList");
  const active = new Map(records().map(x => [x.uid, x]));
  const trash = readTrash().filter(x => !active.has(x.record.uid));
  const single = photos.filter(x => x.deletedAt && active.has(x.recordUid));
  // Fotografie, ku ktorým sa záznam nenašiel, sa nikdy nemažú samy.
  const known = new Set([...active.keys(), ...trash.map(x => x.record.uid)]);
  const lost = readCollection().ok ? photos.filter(x => !known.has(x.recordUid)) : [];

  const rows = [];
  const urls = photoUrls.trash;
  photoUrls.trash = [];
  const addRow = async (title, detail, photoId, restore, remove) => {
    const row = element("div", "saved-item");
    const url = photoId && await photoUrl("thumbs", photoId, "trash").catch(() => "");
    if (url) row.append(photoImage(url, ""));
    const name = element("div", "saved-name");
    name.append(element("strong", "", title), element("span", "muted", detail));
    const actions = element("div", "saved-actions");
    if (restore) {
      const back = element("button", "secondary", "Obnoviť");
      back.type = "button";
      back.onclick = restore;
      actions.append(back, " ");
    }
    const forever = element("button", "secondary", "Zmazať natrvalo");
    forever.type = "button";
    forever.onclick = remove;
    actions.append(forever);
    row.append(name, actions);
    rows.push(row);
  };

  for (const { at, record } of trash) {
    const own = photos.filter(x => x.recordUid === record.uid && !x.deletedAt);
    const title = `${recordLabel(record)}, vzorka ${record.no || 1}`;
    await addRow(title, `Fotografie: ${own.length}, zostáva dní: ${daysLeft(at)}`,
      (own.find(x => x.isMain) || own[0])?.id, () => restoreRecord(record.uid),
      () => removeForever([record.uid], [], title));
  }
  for (const photo of single) {
    const record = active.get(photo.recordUid);
    const title = `Fotografia: ${recordLabel(record)}, vzorka ${record.no}`;
    await addRow(title, `${photo.description || photo.fileName}, zostáva dní: ${daysLeft(photo.deletedAt)}`,
      photo.id, () => restorePhoto(photo.recordUid, photo.id),
      () => removeForever([], [photo.id], title));
  }
  if (lost.length) {
    await addRow(`Fotografie bez záznamu v zbierke: ${lost.length}`,
      "Priradia sa samy, keď obnovíš zálohu s pôvodnou vzorkou.", lost[0].id, null,
      () => removeForever([], lost.map(x => x.id), `fotografie bez záznamu (${lost.length})`));
  }

  if (number !== photoRefresh) return;
  $("trashBox").classList.toggle("hidden", !rows.length);
  $("trashTitle").textContent = `Kôš (${rows.length})`;
  box.replaceChildren(...rows);
  urls.forEach(url => URL.revokeObjectURL(url));
}

function restoreRecord(uid) {
  const item = readTrash().find(x => x.record.uid === uid);
  if (!item || records().some(x => x.uid === uid)) return;
  if (guarded(() => writeCollection([item.record, ...records()]))) {
    refresh();
    showMessage(`Vzorka „${recordLabel(item.record)}“ je obnovená aj s fotografiami.`);
  }
}

async function restorePhoto(uid, id) {
  try {
    await changePhotos(uid, items => {
      const item = items.find(x => x.id === id);
      if (item) Object.assign(item, { deletedAt: null, order: Number.MAX_SAFE_INTEGER });
    });
    openGallery();
    refreshPhotos();
    showMessage("Fotografia je obnovená.");
  } catch (error) {
    showMessage("Fotografiu sa nepodarilo obnoviť: " + error.message, true);
  }
}

async function emptyTrash(uids, photoIds) {
  const photos = await allPhotos();
  const ids = photos.filter(x => uids.includes(x.recordUid)).map(x => x.id);
  await deletePhotosForever([...ids, ...photoIds]);
  if (uids.length) writeTrash(readTrash().filter(x => !uids.includes(x.record.uid)));
}

async function removeForever(uids, photoIds, label) {
  if (!confirm(`Natrvalo zmazať: ${label}? Toto sa už nedá vrátiť späť.`)) return;
  try {
    await emptyTrash(uids, photoIds);
    showMessage("Zmazané natrvalo.");
  } catch (error) {
    showMessage("Zmazanie sa nepodarilo: " + error.message, true);
  }
  refreshPhotos();
}

// Pri štarte: dokončí prerušenú obnovu a vyprázdni položky staršie ako 30 dní.
async function finishPhotoWork() {
  try {
    const done = localStorage.getItem(KEY_IMPORT);
    if (done) {
      await commitStaged(done);
      localStorage.removeItem(KEY_IMPORT);
    }
    await discardStaged(x => Date.now() - Number(x.split("-")[1]) > 3600000);

    if (!readCollection().ok) return;
    const kept = new Set(records().map(x => x.uid));
    const uids = readTrash()
      .filter(x => isExpired(x.at) && !kept.has(x.record.uid)).map(x => x.record.uid);
    const ids = (await allPhotos())
      .filter(x => x.deletedAt && isExpired(x.deletedAt) && kept.has(x.recordUid)).map(x => x.id);
    if (uids.length || ids.length) await emptyTrash(uids, ids);
  } catch (error) {
    console.warn("Údržba fotografií:", error);
  }
}

/* ---------- Kompletná záloha (ZIP) ---------- */

const ZIP_DATA = "mineralclass.json";
const PHOTO_ENDINGS = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic" };

const folderName = record =>
  (normalizeName(record.user.name || record.name).replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "").slice(0, 40) || "vzorka") + "-vzorka-" + record.no;

async function buildFullBackup() {
  if (!readCollection().ok) throw Error("Zbierka sa nedá prečítať. Vytvor zálohu bez fotografií, obsahuje aj poškodený obsah.");
  const backup = buildBackup();
  const byUid = new Map(backup.collection.records.map(x => [x.uid, x]));
  const photos = (await allPhotos())
    .filter(x => !x.deletedAt && byUid.has(x.recordUid))
    .sort((a, b) => a.recordUid.localeCompare(b.recordUid) || byOrder(a, b));

  const zip = new ZipWriter();
  const list = [];
  for (const [index, photo] of photos.entries()) {
    showMessage(`Pripravujem zálohu: fotografia ${index + 1} z ${photos.length}…`);
    const name = `${folderName(byUid.get(photo.recordUid))}/${String(photo.order + 1).padStart(2, "0")}-${photo.id}`;
    const files = {};
    for (const [store, folder, ending] of [
      ["images", "fotografie", "jpg"], ["thumbs", "nahlady", "jpg"],
      ...photo.originalSize ? [["originals", "originaly", PHOTO_ENDINGS[photo.originalType] || "bin"]] : []
    ]) {
      const file = await readPhotoFile(store, photo.id);
      if (!file) throw Error(`Fotografia „${photo.fileName}“ sa nedá prečítať, záloha by nebola úplná.`);
      files[store] = `${folder}/${name}.${ending}`;
      zip.add(files[store], new Uint8Array(file.data));
    }
    const { pending, deletedAt, ...info } = photo;
    list.push({ ...info, files });
  }
  Object.assign(backup, {
    contents: "Kompletná záloha: zbierka, poznámky a fotografie.",
    photosIncluded: true, photoCount: list.length, photos: list
  });
  zip.add(ZIP_DATA, new TextEncoder().encode(JSON.stringify(backup, null, 2)));
  return { blob: zip.finish(), backup };
}

async function exportFull() {
  if (busy) return;
  setBusy(true);
  try {
    const { blob, backup } = await buildFullBackup();
    showMessage("Kontrolujem vytvorenú zálohu…");
    await readFullBackup(blob);
    download(blob, backupName("kompletna-zaloha", "zip"));
    try { localStorage.setItem(KEY_EXPORT_FULL, backup.exportedAt); } catch { /* nie je dôležité */ }
    renderSaved();
    const originals = backup.photos.filter(x => x.originalSize).length;
    showMessage(`Kompletná záloha (vzorky: ${backup.recordCount}, fotografie: ${backup.photoCount}, ${megabytes(blob.size)}) je skontrolovaná a sťahuje sa. Over, či je súbor v priečinku Stiahnuté.` +
      (originals ? ` Pozor: obsahuje aj originály (${originals}), v ktorých môže byť poloha GPS.` : ""));
  } catch (error) {
    console.warn("Záloha:", error);
    showMessage("Kompletnú zálohu sa nepodarilo vytvoriť: " + error.message + " Zbierka ostala bez zmeny.", true);
  } finally {
    setBusy(false);
  }
}

const photoFile = async (zip, prefix, photo, store) => {
  const bytes = await zip.read(prefix + photo.files[store]);
  const type = imageType(bytes);
  if (store !== "originals") {
    if (type !== "image/jpeg") throw Error(BAD_ZIP);
    return { type, data: stripJpeg(bytes).buffer };
  }
  if (!type) throw Error(BAD_ZIP);
  return { type, data: bytes.slice().buffer };
};

// Prečíta a skontroluje celú zálohu vrátane každej fotografie. Nič nemení.
async function readFullBackup(file) {
  const zip = await openZip(file);
  // Po rozbalení a zabalení v počítači bývajú súbory v spoločnom priečinku.
  const paths = zip.names.filter(x => !x.startsWith("__MACOSX/") &&
    (x === ZIP_DATA || x.endsWith("/" + ZIP_DATA)));
  if (paths.length !== 1) throw Error("Súbor ZIP nie je kompletnou zálohou aplikácie MineralClass.");
  const prefix = paths[0].slice(0, -ZIP_DATA.length);

  const parsed = parseBackup(new TextDecoder().decode(await zip.read(paths[0], 1e8)), true);
  const { data, records: items } = parsed;
  const uids = new Set(items.map(x => x.uid));
  if (data.photosIncluded !== true || !Array.isArray(data.photos) || data.photoCount !== data.photos.length) {
    throw Error("Zoznam fotografií v zálohe je neúplný.");
  }

  const ids = new Set();
  const whole = x => Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0;
  const photos = data.photos.map(x => {
    const files = x?.files;
    if (!files || typeof x.id !== "string" || !/^[\w-]{1,80}$/.test(x.id) || ids.has(x.id) ||
        !uids.has(x.recordUid) || !["images", "thumbs"].every(k => typeof files[k] === "string") ||
        (files.originals !== undefined && typeof files.originals !== "string")) {
      throw Error("Zoznam fotografií v zálohe je poškodený.");
    }
    ids.add(x.id);
    return {
      id: x.id, recordUid: x.recordUid, fileName: text(x.fileName) || "fotografia",
      description: text(x.description).slice(0, 300), addedAt: text(x.addedAt) || now(),
      type: "image/jpeg", size: whole(x.size), width: whole(x.width), height: whole(x.height),
      order: whole(x.order), isMain: x.isMain === true, deletedAt: null,
      sourceType: text(x.sourceType), sourceSize: whole(x.sourceSize),
      originalType: files.originals ? text(x.originalType) : "",
      originalSize: files.originals ? whole(x.originalSize) : 0,
      files
    };
  });

  for (const photo of photos) {
    for (const store of Object.keys(photo.files)) {
      if (!PHOTO_STORES.includes(store)) throw Error(BAD_ZIP);
      const file = await photoFile(zip, prefix, photo, store);
      if (store === "images") photo.size = file.data.byteLength;
      if (store === "originals") {
        photo.originalSize = file.data.byteLength;
        photo.originalType = file.type;
      }
    }
  }
  return { ...parsed, photos, load: (photo, store) => photoFile(zip, prefix, photo, store) };
}

async function importFull(file) {
  if (busy) return;
  setBusy(true);
  const pending = `import-${Date.now()}-${newId()}`;
  let committed = false;
  try {
    showMessage("Kontrolujem celú zálohu, zatiaľ sa nič nemení…");
    const { records: incoming, photos, mode, load } = await readFullBackup(file);
    if (!incoming.length) throw Error("Záloha neobsahuje žiadne záznamy.");

    const minerals = await loadDatabase();
    const { records: result, stats } = combine(records(), incoming, minerals, mode);
    const present = new Map((await allPhotos()).map(x => [x.id, x]));
    const fresh = photos.filter(x => !present.has(x.id));
    const restore = photos.filter(x => present.get(x.id)?.deletedAt &&
      present.get(x.id).recordUid === x.recordUid).map(x => x.id);

    if (readCollection().ok && !stats.added && !stats.merged && !fresh.length && !restore.length) {
      showMessage("Všetky vzorky aj fotografie zo zálohy už máš. Nič sa nezmenilo.");
      return;
    }
    if (!confirm(`Kompletná záloha je v poriadku.\nPribudnú fotografie: ${fresh.length}` +
      (restore.length ? `\nObnovia sa z koša: ${restore.length}` : "") +
      `\n\n${importQuestion(incoming, stats)}`)) {
      showMessage("Obnova bola zrušená. Nič sa nezmenilo.");
      return;
    }

    // 1. Fotografie sa pripravia bokom. Zvyšky skoršej prerušenej obnovy sa odstránia.
    if (!localStorage.getItem(KEY_IMPORT)) await discardStaged(() => true);
    for (const [index, photo] of fresh.entries()) {
      showMessage(`Obnovujem fotografiu ${index + 1} z ${fresh.length}…`);
      const data = {};
      for (const store of Object.keys(photo.files)) data[store] = await load(photo, store);
      const { files, ...info } = photo;
      await stagePhoto(info, data, pending);
    }

    // 2. Zbierka sa zapíše naraz. Od tejto chvíle obnova platí.
    const { records: final } = combine(records(), incoming, minerals, mode);
    rememberForUndo("obnovenie zo zálohy");
    setItemChecked(KEY_IMPORT, pending);
    try {
      writeCollection(final);
    } catch (error) {
      localStorage.removeItem(KEY_IMPORT);
      throw error;
    }
    committed = true;

    // 3. Fotografie sa zviditeľnia jednou transakciou. Po prerušení to dokončí ďalší štart.
    await commitStaged(pending, restore);
    localStorage.removeItem(KEY_IMPORT);
    refresh();
    showMessage(`Obnova dokončená. Vzorky – pribudlo: ${stats.added}, doplnené: ${stats.merged}, bez zmeny: ${stats.unchanged}. Fotografie – pribudlo: ${fresh.length}, z koša: ${restore.length}.`);
  } catch (error) {
    console.warn("Obnova:", error);
    if (committed) {
      refresh();
      showMessage("Záznamy sú obnovené, fotografie sa zobrazia po opätovnom otvorení aplikácie.", true);
    } else {
      await discardStaged(x => x === pending).catch(() => {});
      throw isStorageFull(error) ? Error(STORAGE_FULL) : error;
    }
  } finally {
    setBusy(false);
  }
}

$("fullExportBtn").addEventListener("click", exportFull);

/* ---------- Štart aplikácie ---------- */
start();
