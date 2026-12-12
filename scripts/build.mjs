#!/usr/bin/env node
/*
 * Construye dist/ a partir de public/.
 *   - Expande cada <img> del manifiesto a <picture> con AVIF, WebP y JPG.
 *   - Pone hash a CSS, JS, fuentes y sprite para la caché inmutable de /static/.
 * No usa sharp: las imágenes ya vienen optimizadas en public/static/img.
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLICO = join(RAIZ, "public");
const DIST = join(RAIZ, "dist");
const manifiesto = JSON.parse(readFileSync(join(RAIZ, "imagenes.manifest.json"), "utf8"));

// La configuración es un archivo para el navegador: se ejecuta aquí con un window de mentira.
const entorno = { window: {} };
vm.runInNewContext(readFileSync(join(PUBLICO, "assets", "js", "tours-config.js"), "utf8"), entorno);
const config = entorno.window.TOURS_CONFIG;
const ORDEN = config.destinoDestacado === "chiapas" ? ["chiapas", "bcs"] : ["bcs", "chiapas"];
const OG_DESTINO = { bcs: "loreto-mulege-logo", chiapas: "lagos-de-colon-logo" };

// Ancho aproximado que ocupa cada imagen, para que el navegador elija la variante correcta.
const COL = "calc(100vw - 48px)";
const TAMANOS = {
  menu: "(max-width: 699px) calc(100vw - 32px), 33vw",
  "portada-solo": "(max-width: 899px) 100vw, 80vw",
  ballena: "(max-width: 1099px) calc(100vw - 48px), 380px",
  tile: `(max-width: 560px) ${COL}, (max-width: 1000px) calc(50vw - 32px), 290px`,
  "tile-big": `(max-width: 1000px) ${COL}, 590px`,
  mosaic: "(max-width: 980px) 58vw, 340px",
  gallery: `(max-width: 500px) ${COL}, (max-width: 1000px) 46vw, 290px`,
  dest: `(max-width: 900px) ${COL}, 540px`,
  "stay-full": `(max-width: 980px) ${COL}, 572px`,
  "stay-half": "(max-width: 980px) 48vw, 280px",
  avatar: "48px",
  thumb: "44px",
  cross: `(max-width: 760px) ${COL}, 590px`,
  clip: "(max-width: 860px) calc(100vw - 88px), 300px",
  extra: `(max-width: 980px) ${COL}, 560px`,
  // La foto (16:9) llena a lo alto un recuadro vertical de 414 px (290 px en móvil): se ve así de ancha.
  "collage-main": "(max-width: 560px) 516px, 736px",
  "collage-side": "(max-width: 980px) 42vw, 250px",
  about: `(max-width: 980px) min(560px, calc(100vw - 72px)), 568px`,
  cefr: `(max-width: 980px) ${COL}, 500px`,
  cert: "120px",
  portal: "(max-width: 860px) 42vw, 250px",
};
const MINIATURAS_YT = { "hqdefault.jpg": [480, 360], "mqdefault.jpg": [320, 180], "maxresdefault.jpg": [1280, 720] };

function listar(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? listar(p) : [p];
  });
}
const aUrl = (archivo) => "/" + relative(DIST, archivo).split(sep).join("/");
const conHash = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 10);

/* ---------- 1. Copia y assets con hash ---------- */
rmSync(DIST, { recursive: true, force: true });
cpSync(PUBLICO, DIST, { recursive: true, filter: (p) => basename(p) !== ".DS_Store" });
mkdirSync(join(DIST, "static", "a"), { recursive: true });

const mapa = new Map(); // /assets/css/tours.css -> /static/a/tours.abc123.css
function publicarConHash(archivo, contenido) {
  const buf = contenido ?? readFileSync(archivo);
  const ext = extname(archivo);
  const salida = `/static/a/${basename(archivo, ext)}.${conHash(buf)}${ext}`;
  writeFileSync(join(DIST, salida), buf);
  mapa.set(aUrl(archivo), salida);
  rmSync(archivo);
}

const todos = listar(DIST);
todos.filter((f) => f.endsWith(".woff2")).forEach((f) => publicarConHash(f));
todos.filter((f) => /[\\/]assets[\\/]img[\\/]logos[\\/].+\.(svg|webp)$/.test(f)).forEach((f) => publicarConHash(f));
todos.filter((f) => /[\\/]assets[\\/]img[\\/]icons\.svg$/.test(f)).forEach((f) => publicarConHash(f));
todos.filter((f) => /[\\/]assets[\\/]img[\\/]qr[\\/].+\.svg$/.test(f)).forEach((f) => publicarConHash(f));
todos.filter((f) => /[\\/]assets[\\/]js[\\/].+\.js$/.test(f)).forEach((f) => publicarConHash(f));
todos.filter((f) => /[\\/]assets[\\/]cv[\\/]/.test(f)).forEach((f) => publicarConHash(f));
todos.filter((f) => /[\\/]assets[\\/]css[\\/].+\.css$/.test(f)).forEach((f) => {
  const url = aUrl(f);
  const css = readFileSync(f, "utf8").replace(/url\((["']?)(?!data:|https?:)([^"')]+)\1\)/g, (m, q, ruta) => {
    const destino = mapa.get(posix.resolve(posix.dirname(url), ruta));
    if (!destino) throw new Error(`${url}: no encuentro ${ruta}`);
    return `url("${destino}")`;
  });
  publicarConHash(f, css);
});

/* ---------- 2. Imágenes ---------- */
const escapar = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const srcset = (lista) => lista.map((v) => `${v.ruta} ${v.w}w`).join(", ");
const mayor = (lista) => lista[lista.length - 1];
const claveDe = (ruta) => ruta.replace(/^\//, "").replace(/\?.*$/, "").replace(/\.[a-z0-9]+$/i, "");

function atributos(etiqueta) {
  const attrs = new Map();
  for (const m of etiqueta.matchAll(/([a-zA-Z_:][\w:.-]*)(?:="([^"]*)")?/g)) {
    if (m[1] !== "img") attrs.set(m[1], m[2] ?? "");
  }
  return attrs;
}
const serializar = (attrs) => [...attrs].map(([k, v]) => (v === "" && k !== "alt" ? k : `${k}="${v}"`)).join(" ");

function expandirImg(etiqueta, pagina, avisos, cargas) {
  const attrs = atributos(etiqueta);
  const src = attrs.get("src");
  if (!src || attrs.has("data-sin-picture")) { attrs.delete("data-sin-picture"); return `<img ${serializar(attrs)}>`; }

  if (/^https?:/.test(src)) {
    const yt = MINIATURAS_YT[src.split("/").pop()];
    if (yt && !attrs.has("width")) { attrs.set("width", String(yt[0])); attrs.set("height", String(yt[1])); }
    attrs.set("decoding", "async");
    if (!attrs.has("loading")) attrs.set("loading", "lazy");
    return `<img ${serializar(attrs)}>`;
  }

  const ruta = posix.resolve(posix.dirname(pagina), src.split("?")[0]);
  const datos = manifiesto[claveDe(ruta)];
  if (!datos) {
    if (!mapa.has(ruta) && !existsSync(join(DIST, ruta))) avisos.push(`${pagina}: imagen inexistente ${src}`);
    attrs.set("decoding", "async");
    return `<img ${serializar(attrs)}>`;
  }

  const preset = attrs.get("data-sizes");
  const sizes = TAMANOS[preset];
  if (!sizes) avisos.push(`${pagina}: ${src} sin data-sizes válido (${preset})`);
  attrs.delete("data-sizes");
  const prioritaria = attrs.has("data-lcp");
  attrs.delete("data-lcp");

  const { avif, webp, jpg } = datos.variantes;
  attrs.set("src", (jpg.find((v) => v.w === 768) || mayor(jpg)).ruta);
  attrs.set("srcset", srcset(jpg));
  attrs.set("sizes", sizes || "100vw");
  attrs.set("width", String(datos.width));
  attrs.set("height", String(datos.height));
  const grande = datos.visor || mayor(webp);
  attrs.set("data-full", grande.ruta);
  attrs.set("data-full-w", String(grande.w));
  attrs.set("data-full-h", String(grande.h));
  if (!attrs.has("alt")) attrs.set("alt", "");
  if (prioritaria) {
    attrs.delete("loading");
    attrs.set("fetchpriority", "high");
    attrs.set("decoding", "async");
    cargas.push(`<link rel="preload" as="image" type="image/avif" imagesrcset="${srcset(avif)}" imagesizes="${escapar(sizes || "100vw")}" fetchpriority="high">`);
  } else {
    attrs.set("loading", "lazy");
    attrs.set("decoding", "async");
  }
  return `<picture><source type="image/avif" srcset="${srcset(avif)}" sizes="${escapar(sizes || "100vw")}"><source type="image/webp" srcset="${srcset(webp)}" sizes="${escapar(sizes || "100vw")}"><img ${serializar(attrs)}></picture>`;
}

/* ---------- 3. Sección de ballena, armada desde la configuración ---------- */
const textoHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
function seccionBallena() {
  const { frase, fotos, videos } = config.ballena;
  const listaFotos = fotos.map((f, i) =>
    `<button type="button"><img data-sizes="ballena" src="/${f.src}" alt="${textoHtml(f.alt.en)}" data-i18n-alt="w.foto.${i}"></button>`
  ).join("\n      ");
  const listaVideos = videos.map((v, i) =>
    (v.numero ? `<!-- ${v.numero} -->` : "") +
    `<li><button class="vcard" type="button" data-video="${v.id}"${v.numero ? ` data-numero="${v.numero}"` : ""}><span class="vcard__thumb"><img src="https://i.ytimg.com/vi/${v.id}/hqdefault.jpg" alt=""><span class="tile__play"><svg class="i"><use href="/assets/img/icons.svg#play"/></svg></span></span>` +
    `<span class="vcard__body"><span class="sr-only" data-i18n="w.play">Play video:</span> <span data-i18n="w.video.${i}">${textoHtml(v.titulo.en)}</span></span></button></li>`
  ).join("\n      ");
  return `<section class="ballena" id="ballena" aria-labelledby="ballena-frase">
  <div class="container">
    <h2 class="ballena__frase" id="ballena-frase" data-i18n="w.frase">${textoHtml(frase.en)}</h2>
    <p class="autentico"><svg class="i"><use href="/assets/img/icons.svg#camera"/></svg><span data-i18n="t.authentic"><b>All pictures and videos are authentic</b> — taken on our own tours.</span></p>
    ${fotos.length ? `<div class="ballena__fotos" data-gallery data-n="${fotos.length}" role="group" aria-label="Blue whale photos" data-i18n-aria="w.fotos">
      ${listaFotos}
    </div>` : ""}
    <div class="ballena__vhead">
      <h3 id="ballena-videos" data-i18n="w.videos">Blue whale videos</h3>
      <div class="rail-nav" data-rail="ballena-lista" hidden>
        <button class="rail-nav__btn" type="button" data-rail-prev aria-controls="ballena-lista" aria-label="Previous videos" data-i18n-aria="w.prev"><svg class="i"><use href="/assets/img/icons.svg#arrow"/></svg></button>
        <button class="rail-nav__btn" type="button" data-rail-next aria-controls="ballena-lista" aria-label="Next videos" data-i18n-aria="w.next"><svg class="i"><use href="/assets/img/icons.svg#arrow"/></svg></button>
      </div>
    </div>
    <ul class="ballena__videos" id="ballena-lista" aria-labelledby="ballena-videos">
      ${listaVideos}
    </ul>
  </div>
</section>`;
}

/* ---------- 4. QR flotante: el diseño del cliente, en public/assets/img/qr ---------- */
const rutaQr = "/assets/img/qr/qr_logo-spectacultours.svg";
if (!mapa.has(rutaQr)) throw new Error(`Falta ${rutaQr}`);
const estiloQr = readFileSync(join(RAIZ, "scripts", "parciales", "comun.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\n+/g, "\n").trim();
const { en: qrEn } = config.qrTextos;
const bloqueQr = `<style>${estiloQr}</style>
<button class="qr" id="qrAbrir" type="button" aria-label="${textoHtml(qrEn.ampliar)}" aria-haspopup="dialog"><img src="${rutaQr}" alt="" width="160" height="160"><span>${textoHtml(qrEn.escanea)}</span></button>
<div class="qr-modal" id="qrModal" role="dialog" aria-modal="true" aria-label="${textoHtml(qrEn.modal)}" hidden>
  <button class="qr-modal__cerrar" type="button" aria-label="${textoHtml(qrEn.cerrar)}"><span aria-hidden="true">×</span></button>
  <div class="qr-modal__caja">
    <img class="qr-modal__codigo" src="${rutaQr}" alt="${textoHtml(qrEn.alt)}" width="420" height="420">
    <p class="qr-modal__texto">${textoHtml(qrEn.modal)}</p>
  </div>
</div>`;

/* ---------- 5. Páginas ---------- */
const avisos = [];
for (const archivo of listar(DIST).filter((f) => f.endsWith(".html"))) {
  const url = aUrl(archivo);
  const pagina = url.endsWith("/") ? url : url.replace(/[^/]*$/, "");
  let html = readFileSync(archivo, "utf8");
  const cargas = [];

  html = html.replace("<!--ballena-->", seccionBallena);
  html = html.replace("<!--qr-->", () => bloqueQr);

  // Orden de los destinos según destinoDestacado.
  html = html.replace(/<!--destinos-->([\s\S]*?)<!--\/destinos-->/g, (m, bloque) => {
    const partes = Object.fromEntries(
      ORDEN.map((d) => [d, bloque.match(new RegExp(`<!--d:${d}-->([\\s\\S]*?)<!--/d:${d}-->`))?.[1] ?? ""])
    );
    const separador = bloque.match(/<!--\/d:\w+-->(\s*)<!--d:/)?.[1] ?? "";
    return ORDEN.map((d) => partes[d]).join(separador);
  });
  // La primera portada de la página es la imagen principal.
  html = html.replace("<img data-portada", "<img data-lcp").replaceAll("<img data-portada ", "<img ");
  if (url === "/index.html") {
    html = html.replace(/(<meta property="og:image" content="[^"]*\/og\/)[^"]+"/, `$1${OG_DESTINO[ORDEN[0]]}.jpg"`);
  }

  html = html.replace(/<img\b[^>]*>/g, (m) => expandirImg(m, pagina + "index.html", avisos, cargas));

  // Tamaño real del PNG del CV (el visor lo necesita). Se lee del encabezado del archivo.
  const pngCv = join(PUBLICO, "english", "assets", "cv", "fast-english-cv.png");
  if (html.includes("data-cv-w") && existsSync(pngCv)) {
    const cab = readFileSync(pngCv).subarray(16, 24);
    html = html.replace('data-cv-w="0" data-cv-h="0"', `data-cv-w="${cab.readUInt32BE(0)}" data-cv-h="${cab.readUInt32BE(4)}"`);
  }

  // Versión grande que abren los visores de fotos.
  html = html.replace(/\b(data-photo|data-full-src)="([^"]+)"/g, (m, attr, src) => {
    const datos = manifiesto[claveDe(posix.resolve(pagina, src))];
    if (!datos) { avisos.push(`${url}: ${attr} sin manifiesto: ${src}`); return m; }
    const v = datos.visor || mayor(datos.variantes.webp);
    return `${attr === "data-photo" ? "data-photo" : "data-full"}="${v.ruta}" data-full-w="${v.w}" data-full-h="${v.h}"`;
  });

  // CSS, JS y sprite con hash.
  html = html.replace(/\b(href|src|data-icons|data-pswp-js|data-pswp-css|data-cv-png)="([^"#?]+)(#[^"]*)?"/g, (m, attr, ruta, frag = "") => {
    if (/^[a-z]+:/i.test(ruta)) return m;
    const destino = mapa.get(posix.resolve(pagina, ruta));
    return destino ? `${attr}="${destino}${frag}"` : m;
  });

  if (cargas.length) html = html.replace(/(\s*)<link rel="stylesheet"/, `$1${cargas.join("$1")}$1<link rel="stylesheet"`);
  writeFileSync(archivo, html);
}

if (avisos.length) {
  console.error(avisos.join("\n"));
  process.exit(1);
}
console.log(`dist/ listo: ${mapa.size} assets con hash, ${Object.keys(manifiesto).length} imágenes en el manifiesto.`);
