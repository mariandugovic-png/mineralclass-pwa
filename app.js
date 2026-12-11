const $ = id => document.getElementById(id);
let current = null;
const KEY = "mineralclass-saved-v1";
const saved = () => { try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { return []; } };
const store = items => localStorage.setItem(KEY, JSON.stringify(items));
const enc = s => encodeURIComponent(s.trim());

function showMessage(msg, error=false){ $("message").textContent=msg; $("message").style.color=error?"#a33":"#66736d"; }
function sourceLinks(name){
  const q=enc(name);
  $("sources").innerHTML="";
  [
    ["Mindat",`https://www.mindat.org/search.php?search=${q}`],
    ["Webmineral",`https://webmineral.com/search.shtml?search=${q}`],
    ["Mineralienatlas",`https://www.mineralienatlas.de/lexikon/index.php/MineralData?mineral=${q}`],
    ["Google Scholar",`https://scholar.google.com/scholar?q=${q}+mineral+Strunz`]
  ].forEach(([label,url])=>{const a=document.createElement("a");a.href=url;a.target="_blank";a.rel="noopener";a.textContent=label;$("sources").append(a);});
}
async function lookup(name){
  showMessage("Vyhľadávam presný názov minerálu…");
  $("result").classList.add("hidden");

  const aliases = {
    "alofan": "Allophane",
    "allophane": "Allophane",
    "allofan": "Allophane"
  };

  const canonical = aliases[name.trim().toLowerCase()] || name.trim();

  try {
    const url = `https://en.wikipedia.org/w/api.php?action=query&titles=${enc(canonical)}&prop=extracts&exintro=1&explaintext=1&exchars=1300&format=json&origin=*`;

    const response = await fetch(url);

    if(!response.ok){
      throw Error("HTTP " + response.status);
    }

    const data = await response.json();
    const pages = Object.values(data.query?.pages || {});

    const page = pages.find(p => !p.missing);

    if(!page){
      current = {
        entered: name,
        canonical: canonical,
        strunz: "",
        note: "Presný článok sa nenašiel. Identifikácia minerálu nie je potvrdená.",
        formula: ""
      };

      render(current);
      showMessage("Minerál sa nepodarilo jednoznačne overiť.", true);
      return;
    }

    current = {
      entered: name,
      canonical: canonical,
      strunz: "",
      note: page.extract || "Opis nie je dostupný.",
      formula: ""
    };

    render(current);

    showMessage(
      "Názov bol vyhľadaný. Mineralogické údaje a Strunzovu klasifikáciu treba ešte overiť v odbornom zdroji."
    );

  } catch(error) {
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
function render(item){
  $("result").classList.remove("hidden");
  $("canonical").textContent=item.canonical||item.entered;
  $("entered").textContent=item.entered;
  $("strunz").textContent=item.strunz||"Nenašla sa spoľahlivo overená hodnota. Pozri odborné zdroje nižšie.";
  $("note").textContent=item.note||"—";
  $("formula").textContent=item.formula||"Nie je automaticky overený.";
  $("editCanonical").value=item.canonical||"";
  $("editStrunz").value=item.strunz||"";
  $("editNote").value=item.note||"";
  $("editFormula").value=item.formula||"";
  $("saveBtn").textContent=saved().some(x=>x.entered.toLowerCase()===item.entered.toLowerCase())?"★ Uložené":"☆ Uložiť";
  sourceLinks(item.canonical||item.entered);
}
function renderSaved(){
  const list=saved();$("savedList").innerHTML="";
  if(!list.length){$("savedList").innerHTML='<p class="muted">Zatiaľ nemáš uložené žiadne nerasty.</p>';return;}
  list.forEach((item,i)=>{const row=document.createElement("div");row.className="saved-item";const name=document.createElement("strong");name.textContent=item.canonical||item.entered;const actions=document.createElement("div");const open=document.createElement("button");open.className="secondary";open.textContent="Otvoriť";open.onclick=()=>{current=item;render(item);window.scrollTo({top:0,behavior:"smooth"});};const del=document.createElement("button");del.className="secondary";del.textContent="Odstrániť";del.onclick=()=>{const a=saved();a.splice(i,1);store(a);renderSaved();};actions.append(open,del);row.append(name,actions);$("savedList").append(row);});
}
$("searchForm").addEventListener("submit",e=>{e.preventDefault();const n=$("mineralName").value.trim();if(n)lookup(n);});
$("editForm").addEventListener("submit",e=>{e.preventDefault();if(!current)return;current={...current,canonical:$("editCanonical").value.trim()||current.entered,strunz:$("editStrunz").value.trim(),note:$("editNote").value.trim(),formula:$("editFormula").value.trim()};render(current);showMessage("Údaje boli aktualizované.");});
$("saveBtn").addEventListener("click",()=>{if(!current)return;const a=saved().filter(x=>x.entered.toLowerCase()!==current.entered.toLowerCase());a.unshift(current);store(a);render(current);renderSaved();showMessage("Nerast bol uložený v tomto zariadení.");});
$("clearSaved").addEventListener("click",()=>{if(confirm("Naozaj vymazať všetky uložené nerasty?")){store([]);renderSaved();}});
window.addEventListener("online",()=>{$("online").textContent="Online";});window.addEventListener("offline",()=>{$("online").textContent="Offline";});
renderSaved();
if("serviceWorker" in navigator && location.protocol.startsWith("http")) navigator.serviceWorker.register("./sw.js").catch(()=>{});
