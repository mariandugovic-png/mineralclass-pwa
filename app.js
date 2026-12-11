
const $ = id => document.getElementById(id);

let current = null;
let mineralDatabase = null;

const KEY = "mineralclass-saved-v1";

const saved = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "[]");
  } catch {
    return [];
  }
};

const store = items =>
  localStorage.setItem(KEY, JSON.stringify(items));

const enc = s => encodeURIComponent(s.trim());

function normalizeName(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

function showMessage(msg, error = false) {
  $("message").textContent = msg;
  $("message").style.color = error ? "#a33" : "#66736d";
}

async function loadDatabase() {
  if (mineralDatabase) return mineralDatabase;

  try {
    const response = await fetch("./minerals.json");

    if (!response.ok) {
      throw Error("HTTP " + response.status);
    }

    const data = await response.json();

    if (!Array.isArray(data.minerals)) {
      throw Error("Nesprávna štruktúra databázy.");
    }

    mineralDatabase = data.minerals;
    return mineralDatabase;

  } catch (error) {
    console.warn("Vlastná databáza nie je dostupná:", error);
    return [];
  }
}

async function findInDatabase(name) {
  const minerals = await loadDatabase();
  const search = normalizeName(name);

  return minerals.find(mineral => {
    const names = [
      mineral.name,
      ...(mineral.synonyms || []),
      ...Object.values(mineral.names || {}).flat()
    ];

    return names.some(item => normalizeName(item) === search);
  }) || null;
}

function sourceLinks(name) {
  const q = enc(name);
  $("sources").innerHTML = "";

  [
    ["Mindat", `https://www.mindat.org/search.php?search=${q}`],
    ["Webmineral", `https://webmineral.com/search.shtml?search=${q}`],
    ["Mineralienatlas", `https://www.mineralienatlas.de/lexikon/index.php/MineralData?mineral=${q}`],
    ["Google Scholar", `https://scholar.google.com/scholar?q=${q}+mineral+Strunz`]
  ].forEach(([label, url]) => {
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = label;
    $("sources").append(a);
  });
}

function databaseResult(mineral, entered) {
  const strunz = mineral.strunz || {};

  let strunzText = "";

  if (strunz.verified === true) {
    strunzText = [
      strunz.class ? strunz.class + " – " + (strunz.class_name || "") : "",
      strunz.code || ""
    ].filter(Boolean).join(" | ");
  } else if (strunz.code) {
    strunzText =
      "NEOVERENÉ – pracovný údaj: " +
      strunz.code +
      (strunz.class_name ? " (" + strunz.class_name + ")" : "");
  }

  return {
    databaseId: mineral.id,
    entered: entered,
    canonical: mineral.name,
    strunz: strunzText,
    note: mineral.description || "Opis zatiaľ nie je doplnený v našej databáze.",
    formula: mineral.chemical_formula || "",
    verification: mineral.verification?.status || "pending",
    fromDatabase: true
  };
}

async function lookup(name) {
  showMessage("Prehľadávam vlastnú mineralogickú databázu…");
  $("result").classList.add("hidden");

  const localMineral = await findInDatabase(name);

  if (localMineral) {
    current = databaseResult(localMineral, name);

    render(current);

    const verified = localMineral.verification?.status === "verified";

    showMessage(
      verified
        ? "Minerál bol nájdený vo vlastnej databáze. Údaje sú označené ako overené."
        : "Minerál bol nájdený vo vlastnej databáze. Niektoré údaje ešte čakajú na odborné overenie."
    );

    return;
  }

  showMessage("Vo vlastnej databáze sa nenašiel. Skúšam Wikipédiu…");

  const canonical = name.trim();

  try {
    const url =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${enc(canonical)}&prop=extracts&exintro=1&explaintext=1&exchars=1300&format=json&origin=*`;

    const response = await fetch(url);

    if (!response.ok) {
      throw Error("HTTP " + response.status);
    }

    const data = await response.json();
    const pages = Object.values(data.query?.pages || {});
    const page = pages.find(p => !p.missing);

    if (!page) {
      current = {
        entered: name,
        canonical: canonical,
        strunz: "",
        note: "Presný článok sa nenašiel. Identifikácia minerálu nie je potvrdená.",
        formula: ""
      };

      render(current);
      showMessage("Minerál sa nepodarilo jednoznačne identifikovať.", true);
      return;
    }

    current = {
      entered: name,
      canonical: canonical,
      strunz: "",
      note: page.extract || "Opis nie je dostupný.",
      formula: "",
      fromDatabase: false
    };

    render(current);

    showMessage(
      "Názov bol vyhľadaný na Wikipédii. Údaje treba overiť v odbornom zdroji."
    );

  } catch (error) {
    current = {
      entered: name,
      canonical: canonical,
      strunz: "",
      note: "Online vyhľadávanie sa nepodarilo. Údaje treba overiť v odbornom zdroji.",
      formula: ""
    };

    render(current);
    showMessage("Chyba vyhľadávania: " + error.message, true);
  }
}

function render(item) {
  $("result").classList.remove("hidden");

  $("canonical").textContent = item.canonical || item.entered;
  $("entered").textContent = item.entered;
  $("strunz").textContent =
    item.strunz || "Nenašla sa spoľahlivo overená hodnota. Pozri odborné zdroje nižšie.";
  $("note").textContent = item.note || "—";
  $("formula").textContent = item.formula || "Nie je automaticky overený.";

  $("editCanonical").value = item.canonical || "";
  $("editStrunz").value = item.strunz || "";
  $("editNote").value = item.note || "";
  $("editFormula").value = item.formula || "";

  $("saveBtn").textContent = saved().some(
    x => normalizeName(x.entered) === normalizeName(item.entered)
  ) ? "★ Uložené" : "☆ Uložiť";

  sourceLinks(item.canonical || item.entered);
}

function renderSaved() {
  const list = saved();
  $("savedList").innerHTML = "";

  if (!list.length) {
    $("savedList").innerHTML =
      '<p class="muted">Zatiaľ nemáš uložené žiadne nerasty.</p>';
    return;
  }

  list.forEach((item, i) => {
    const row = document.createElement("div");
    row.className = "saved-item";

    const name = document.createElement("strong");
    name.textContent = item.canonical || item.entered;

    const actions = document.createElement("div");

    const open = document.createElement("button");
    open.className = "secondary";
    open.textContent = "Otvoriť";
    open.onclick = () => {
      current = item;
      render(item);
      window.scrollTo({ top: 0, behavior: "smooth" });
    };

    const del = document.createElement("button");
    del.className = "secondary";
    del.textContent = "Odstrániť";
    del.onclick = () => {
      const items = saved();
      items.splice(i, 1);
      store(items);
      renderSaved();
    };

    actions.append(open, del);
    row.append(name, actions);
    $("savedList").append(row);
  });
}

$("searchForm").addEventListener("submit", e => {
  e.preventDefault();
  const name = $("mineralName").value.trim();
  if (name) lookup(name);
});

$("editForm").addEventListener("submit", e => {
  e.preventDefault();

  if (!current) return;

  current = {
    ...current,
    canonical: $("editCanonical").value.trim() || current.entered,
    strunz: $("editStrunz").value.trim(),
    note: $("editNote").value.trim(),
    formula: $("editFormula").value.trim()
  };

  render(current);
  showMessage("Údaje boli aktualizované.");
});

$("saveBtn").addEventListener("click", () => {
  if (!current) return;

  const items = saved().filter(
    x => normalizeName(x.entered) !== normalizeName(current.entered)
  );

  items.unshift(current);
  store(items);

  render(current);
  renderSaved();

  showMessage("Nerast bol uložený v tomto zariadení.");
});

$("clearSaved").addEventListener("click", () => {
  if (confirm("Naozaj vymazať všetky uložené nerasty?")) {
    store([]);
    renderSaved();
  }
});

window.addEventListener("online", () => {
  $("online").textContent = "Online";
});

window.addEventListener("offline", () => {
  $("online").textContent = "Offline";
});

renderSaved();

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
