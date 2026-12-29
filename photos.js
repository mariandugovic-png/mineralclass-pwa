"use strict";

/* MineralClass 1.4.0 – fotografie vzoriek
   Všetko ostáva v zariadení (IndexedDB). Tento súbor nič neposiela na internet.

   photos    údaje o fotografii: id, recordUid (ID vzorky), fileName, description,
             addedAt, type, size, width, height, order, isMain, deletedAt …
   thumbs    náhľady, images – zmenšené fotografie, originals – voliteľné originály */

const PHOTO_DB = "mineralclass-photos";
const PHOTO_STORES = ["photos", "thumbs", "images", "originals"];
const PHOTO_MAX_SIDE = 2000;
const THUMB_MAX_SIDE = 500;
const PHOTO_QUALITY = 0.85;
const PHOTO_MAX_BYTES = 100 * 1024 * 1024;

/* ---------- Databáza fotografií ---------- */

let photoDbPromise = null;

function openPhotoDb() {
  photoDbPromise ||= new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(Error("Tento prehliadač neumožňuje ukladať fotografie."));
      return;
    }
    const request = indexedDB.open(PHOTO_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("photos", { keyPath: "id" }).createIndex("recordUid", "recordUid");
      for (const name of PHOTO_STORES.slice(1)) db.createObjectStore(name, { keyPath: "id" });
    };
    request.onsuccess = () => {
      const db = request.result;
      const forget = () => { photoDbPromise = null; };
      db.onversionchange = () => { db.close(); forget(); };
      db.onclose = forget;
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch(error => {
    photoDbPromise = null;
    throw error;
  });
  return photoDbPromise;
}

// Jedna transakcia: uloží sa buď všetko, alebo nič.
async function photoTransaction(mode, stores, work) {
  const db = await openPhotoDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result;
    tx.oncomplete = () => resolve(typeof result === "function" ? result() : undefined);
    tx.onabort = () => reject(tx.error || Error("Zápis fotografií bol prerušený."));
    try {
      result = work(tx);
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

const isStorageFull = error => /quota/i.test(`${error?.name} ${error?.message}`);

const readAll = () => photoTransaction("readonly", ["photos"], tx => {
  const request = tx.objectStore("photos").getAll();
  return () => request.result;
});

// Údaje o všetkých uložených fotografiách (bez rozpracovanej obnovy).
const allPhotos = async () => (await readAll()).filter(x => !x.pending);

const byOrder = (a, b) => a.order - b.order || String(a.addedAt).localeCompare(String(b.addedAt));

const photosOf = async uid =>
  (await allPhotos()).filter(x => x.recordUid === uid && !x.deletedAt).sort(byOrder);

const readPhotoFile = (store, id) => photoTransaction("readonly", [store], tx => {
  const request = tx.objectStore(store).get(id);
  return () => request.result || null;
});

// Poradie bez medzier a práve jedna hlavná fotografia.
function tidyPhotos(items) {
  const active = items.filter(x => !x.deletedAt && !x.pending).sort(byOrder);
  const main = active.find(x => x.isMain) || active[0];
  active.forEach((x, index) => { x.order = index; });
  items.forEach(x => { if (!x.pending) x.isMain = x === main; });
  return active;
}

// Zmení fotografie jednej vzorky v jednej transakcii.
const changePhotos = (uid, change, extra) =>
  photoTransaction("readwrite", extra ? PHOTO_STORES : ["photos"], tx => {
    const store = tx.objectStore("photos");
    const request = store.index("recordUid").getAll(uid);
    request.onsuccess = () => {
      const items = request.result;
      change(items);
      tidyPhotos(items);
      items.forEach(x => store.put(x));
    };
    if (extra) extra(tx);
  });

const addPhotoFiles = (tx, id, files) => {
  for (const [store, file] of Object.entries(files)) {
    if (file) tx.objectStore(store).put({ id, type: file.type, data: file.data });
  }
};

const savePhoto = (photo, files) =>
  changePhotos(photo.recordUid, items => {
    items.push({ ...photo, order: Number.MAX_SAFE_INTEGER, isMain: false });
  }, tx => addPhotoFiles(tx, photo.id, files));

const deletePhotosForever = ids =>
  photoTransaction("readwrite", PHOTO_STORES, tx => {
    for (const id of ids) {
      for (const store of PHOTO_STORES) tx.objectStore(store).delete(id);
    }
  });

/* ---------- Obnova fotografií zo zálohy ----------
   Fotografie sa najprv uložia ako rozpracované (pending). Zobrazia sa až po
   úspešnom uložení zbierky. Pri chybe sa odstránia iba tieto rozpracované. */

const stagePhoto = (photo, files, pending) =>
  photoTransaction("readwrite", PHOTO_STORES, tx => {
    // add(): nikdy neprepíše fotografiu, ktorá už existuje.
    tx.objectStore("photos").add({ ...photo, order: 1e6 + photo.order, pending });
    addPhotoFiles(tx, photo.id, files);
  });

const commitStaged = (pending, restoreIds = []) =>
  photoTransaction("readwrite", ["photos"], tx => {
    const store = tx.objectStore("photos");
    const request = store.getAll();
    request.onsuccess = () => {
      const touched = new Set();
      for (const x of request.result) {
        if (x.pending === pending) x.pending = null;
        else if (restoreIds.includes(x.id)) {
          x.deletedAt = null;
          x.order = 1e6 + x.order;
        } else continue;
        touched.add(x.recordUid);
      }
      for (const uid of touched) {
        const items = request.result.filter(x => x.recordUid === uid);
        tidyPhotos(items);
        items.forEach(x => store.put(x));
      }
    };
  });

const discardStaged = async test =>
  deletePhotosForever((await readAll()).filter(x => x.pending && test(x.pending)).map(x => x.id));

/* ---------- Spracovanie obrázka ---------- */

// Druh súboru podľa obsahu, nie podľa prípony.
function imageType(bytes) {
  const ascii = (from, to) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(4, 8) === "ftyp" && /^(heic|heix|heim|heis|hevc|hevx|mif1|msf1|heif)$/.test(ascii(8, 12))) {
    return "image/heic";
  }
  return "";
}

// Odstráni z JPEG všetky opisné údaje (EXIF vrátane GPS, XMP, IPTC, komentáre).
function stripJpeg(bytes) {
  const parts = [bytes.subarray(0, 2)];
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    if (marker === 0xda) break; // začiatok samotného obrazu
    const end = at + 2 + (bytes[at + 2] << 8 | bytes[at + 3]);
    // Ponechá sa iba APP0 (JFIF) a APP2 (farebný profil).
    const describes = marker === 0xfe || marker === 0xe1 || marker >= 0xe3 && marker <= 0xef;
    if (!describes) parts.push(bytes.subarray(at, end));
    at = end;
  }
  parts.push(bytes.subarray(at));
  const out = new Uint8Array(parts.reduce((sum, x) => sum + x.length, 0));
  let to = 0;
  for (const part of parts) {
    out.set(part, to);
    to += part.length;
  }
  return out;
}

async function decodeImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (!image.naturalWidth) throw Error("prázdny obrázok");
    return image;
  } finally {
    // Dekódovaný obrázok už adresu nepotrebuje.
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
}

function drawScaled(source, width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw Error("V zariadení nie je dosť pamäte na spracovanie obrázka.");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, width, height);
  return canvas;
}

// Zmenšuje po krokoch, aby ostali zachované jemné detaily kryštálov.
function shrink(source, width, height, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const goal = Math.max(width, height) * scale;
  let side = Math.max(width, height);
  let image = source;
  while (side / 2 > goal) {
    side = Math.max(goal, Math.min(4096, side / 2));
    const part = side / Math.max(width, height);
    image = drawScaled(image, Math.max(1, Math.round(width * part)), Math.max(1, Math.round(height * part)));
  }
  return drawScaled(image, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
}

async function toJpeg(canvas) {
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", PHOTO_QUALITY));
  if (!blob) throw Error("V zariadení nie je dosť pamäte na spracovanie obrázka.");
  const bytes = stripJpeg(new Uint8Array(await blob.arrayBuffer()));
  if (imageType(bytes) !== "image/jpeg") throw Error("Obrázok sa nepodarilo previesť do JPEG.");
  return { type: "image/jpeg", data: bytes.buffer };
}

async function preparePhoto(file, keepOriginal) {
  if (file.size > PHOTO_MAX_BYTES) throw Error("Súbor je väčší ako 100 MB.");
  const type = imageType(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
  if (!type) throw Error("Nepodporovaný formát. Vyber fotografiu JPG, PNG alebo WebP.");

  let image;
  try {
    image = await decodeImage(new Blob([file], { type }));
  } catch {
    throw Error(type === "image/heic"
      ? "Tento prehliadač nevie otvoriť formát HEIC. Vyber fotografiu vo formáte JPG, alebo ju v telefóne najprv ulož ako JPG."
      : "Obrázok je poškodený alebo sa nedá otvoriť.");
  }

  const full = shrink(image, image.naturalWidth, image.naturalHeight, PHOTO_MAX_SIDE);
  const files = {
    images: await toJpeg(full),
    thumbs: await toJpeg(shrink(full, full.width, full.height, THUMB_MAX_SIDE)),
    originals: keepOriginal ? { type, data: await file.arrayBuffer() } : null
  };
  return {
    files,
    info: {
      type: "image/jpeg",
      size: files.images.data.byteLength,
      width: full.width,
      height: full.height,
      sourceType: type,
      sourceSize: file.size,
      originalType: keepOriginal ? type : "",
      originalSize: keepOriginal ? file.size : 0
    }
  };
}

/* ---------- Súbor ZIP ---------- */

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zipHeader(size, fields) {
  const view = new DataView(new ArrayBuffer(size));
  for (const [at, bytes, value] of fields) {
    if (bytes === 4) view.setUint32(at, value, true);
    else view.setUint16(at, value, true);
  }
  return new Uint8Array(view.buffer);
}

// Zapisuje súbory bez kompresie: fotografie JPEG sú už skomprimované.
class ZipWriter {
  constructor() {
    this.parts = [];
    this.central = [];
    this.size = 0;
    this.count = 0;
    const d = new Date();
    this.time = d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1;
    this.date = d.getFullYear() - 1980 << 9 | d.getMonth() + 1 << 5 | d.getDate();
  }

  add(name, bytes) {
    const label = new TextEncoder().encode(name);
    const crc = crc32(bytes);
    const common = at => [
      [at, 2, 20], [at + 2, 2, 0x800], [at + 4, 2, 0], [at + 6, 2, this.time], [at + 8, 2, this.date],
      [at + 10, 4, crc], [at + 14, 4, bytes.length], [at + 18, 4, bytes.length], [at + 22, 2, label.length]
    ];
    this.central.push(
      zipHeader(46, [[0, 4, 0x02014b50], [4, 2, 20], ...common(6), [42, 4, this.size]]), label);
    // Blob dovolí prehliadaču odložiť údaje mimo pamäte.
    this.parts.push(new Blob([zipHeader(30, [[0, 4, 0x04034b50], ...common(4)]), label, bytes]));
    this.size += 30 + label.length + bytes.length;
    if (++this.count > 65000 || this.size > 3.9e9) {
      throw Error("Fotografií je na jeden súbor ZIP priveľa.");
    }
  }

  finish() {
    const length = this.central.reduce((sum, x) => sum + x.length, 0);
    return new Blob([...this.parts, ...this.central, zipHeader(22, [
      [0, 4, 0x06054b50], [8, 2, this.count], [10, 2, this.count], [12, 4, length], [16, 4, this.size]
    ])], { type: "application/zip" });
  }
}

const BAD_ZIP = "Súbor ZIP je neúplný alebo poškodený.";

async function openZip(file) {
  const read = async (from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer());
  const tailStart = Math.max(0, file.size - 66000);
  const tail = await read(tailStart, file.size);
  const tailView = new DataView(tail.buffer);

  let end = tail.length - 22;
  while (end >= 0 && tailView.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw Error(BAD_ZIP);

  const count = tailView.getUint16(end + 10, true);
  const size = tailView.getUint32(end + 12, true);
  const start = tailView.getUint32(end + 16, true);
  if (start + size > file.size || size > 5e7) throw Error(BAD_ZIP);

  const list = await read(start, start + size);
  const view = new DataView(list.buffer);
  const entries = new Map();
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > list.length || view.getUint32(at, true) !== 0x02014b50) throw Error(BAD_ZIP);
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(list.subarray(at + 46, at + 46 + nameLength));
    if (entries.has(name)) throw Error(BAD_ZIP);
    entries.set(name, {
      encrypted: view.getUint16(at + 8, true) & 1,
      method: view.getUint16(at + 10, true),
      crc: view.getUint32(at + 16, true),
      packed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true)
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }

  // Prečíta jeden súbor a overí jeho veľkosť aj kontrolný súčet.
  const readEntry = async (name, limit = PHOTO_MAX_BYTES) => {
    const entry = entries.get(name);
    if (!entry || entry.encrypted || entry.size > limit) throw Error(BAD_ZIP);
    const head = await read(entry.offset, entry.offset + 30);
    if (head.length < 30) throw Error(BAD_ZIP);
    const headView = new DataView(head.buffer);
    if (headView.getUint32(0, true) !== 0x04034b50) throw Error(BAD_ZIP);
    const from = entry.offset + 30 + headView.getUint16(26, true) + headView.getUint16(28, true);
    let bytes = await read(from, from + entry.packed);

    if (entry.method === 8) {
      // ZIP, ktorý bol rozbalený a znova zabalený v počítači.
      if (!globalThis.DecompressionStream) {
        throw Error("Tento prehliadač nevie otvoriť znova zabalený ZIP. Použi pôvodný súbor zálohy.");
      }
      try {
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        bytes = new Uint8Array(await new Response(stream).arrayBuffer());
      } catch {
        throw Error(BAD_ZIP);
      }
    } else if (entry.method !== 0) throw Error(BAD_ZIP);

    if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) throw Error(BAD_ZIP);
    return bytes;
  };
  return { names: [...entries.keys()], read: readEntry };
}
