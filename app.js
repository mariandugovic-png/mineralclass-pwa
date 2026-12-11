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
  showMessage("Vyhľadávam…"); $("result").classList.add("hidden");
  try{
    const url=`https://sk.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${enc(name+" minerál")}&gsrlimit=5&prop=extracts|pageimages&exintro=1&explaintext=1&exchars=1300&piprop=thumbnail&pithumbsize=300&format=json&origin=*`;
    let data=await fetch(url).then(r=>{if(!r.ok)throw Error("HTTP "+r.status);return r.json();});
    let pages=Object.values(data.query?.pages||{});
    if(!pages.length){
      const fallback=`https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${enc(name+" mineral")}&gsrlimit=5&prop=extracts&exintro=1&explaintext=1&exchars=1300&format=json&origin=*`;
      data=await fetch(fallback).then(r=>r.json()); pages=Object.values(data.query?.pages||{});
    }
    if(!pages.length) throw Error("Nenašiel sa vhodný článok.");
    const p=pages.sort((a,b)=>(b.extract||"").length-(a.extract||"").length)[0];
    current={entered:name,canonical:p.title,strunz:"",note:p.extract||"Opis nie je dostupný.",formula:""};
    render(current); showMessage("Našiel sa informačný článok. Klasifikáciu over v odborných zdrojoch.");
  }catch(e){
    current={entered:name,canonical:name,strunz:"",note:"Automatické vyhľadanie opisu sa nepodarilo. Použi odborné odkazy nižšie alebo údaje doplň ručne.",formula:""};
    render(current);showMessage("Online vyhľadávanie sa nepodarilo: "+e.message,true);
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
