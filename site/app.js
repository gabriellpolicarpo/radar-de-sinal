// Radar de Sinal - front-end (sem build, só JS puro + Leaflet)
"use strict";

const CORES = { VIVO: "#8e44ad", CLARO: "#e74c3c", TIM: "#2f6fdb", OI: "#f1c40f" };
const corOp = (op) => CORES[op] || "#95a5a6";
const TECS = [["2G", 1], ["3G", 2], ["4G", 4], ["5G", 8]];
const tecsDe = (bits) => TECS.filter(([, b]) => bits & b).map(([n]) => n);

const UF_POR_NOME = {
  "Acre": "AC", "Alagoas": "AL", "Amapá": "AP", "Amazonas": "AM", "Bahia": "BA", "Ceará": "CE",
  "Distrito Federal": "DF", "Espírito Santo": "ES", "Goiás": "GO", "Maranhão": "MA", "Mato Grosso": "MT",
  "Mato Grosso do Sul": "MS", "Minas Gerais": "MG", "Pará": "PA", "Paraíba": "PB", "Paraná": "PR",
  "Pernambuco": "PE", "Piauí": "PI", "Rio de Janeiro": "RJ", "Rio Grande do Norte": "RN",
  "Rio Grande do Sul": "RS", "Rondônia": "RO", "Roraima": "RR", "Santa Catarina": "SC", "São Paulo": "SP",
  "Sergipe": "SE", "Tocantins": "TO",
};

const estado = {
  uf: null,
  dados: null,          // { operadoras, sites }
  cache: {},
  resumo: null,
  ponto: null,          // [lat, lon]
  rotulo: "",
  raioKm: 2,
  tecOn: new Set(["2G", "3G", "4G", "5G"]),
  opOff: new Set(),
};

// ---------- mapa ----------
const mapa = L.map("mapa", { preferCanvas: true }).setView([-15.79, -47.88], 11);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  className: "fundo-escuro",
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(mapa);

const camada = L.markerClusterGroup({ chunkedLoading: true, maxClusterRadius: 50, disableClusteringAtZoom: 16 });
mapa.addLayer(camada);
let marcadorBusca = null;
let circuloRaio = null;

mapa.on("click", (e) => definirPonto(e.latlng.lat, e.latlng.lng, null, "Ponto escolhido no mapa"));

// legenda das cores
const legenda = L.control({ position: "bottomright" });
legenda.onAdd = () => {
  const d = L.DomUtil.create("div", "legenda");
  d.innerHTML = Object.entries(CORES)
    .map(([op, cor]) => `<div><span class="bolinha" style="background:${cor}"></span> ${op}</div>`).join("")
    + `<div><span class="bolinha" style="background:#95a5a6"></span> Outras</div>`
    + `<div><span class="bolinha" style="background:#666;box-shadow:0 0 0 2px #fff"></span> Tem 5G</div>`
    + `<div class="cinza">Passe o mouse numa antena para ver os detalhes</div>`;
  L.DomEvent.disableClickPropagation(d);
  return d;
};
legenda.addTo(mapa);

// ---------- utilidades ----------
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function distKm(a, b, c, d) {
  const R = 6371, r = Math.PI / 180;
  const dLat = (c - a) * r, dLon = (d - b) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
const fmtDist = (km) => (km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1).replace(".", ",")} km`);

function carregando(on) { $("#carregando").hidden = !on; }

async function getJSON(url) {
  const r = await fetch(url, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`${r.status} em ${url}`);
  return r.json();
}

// ---------- dados ----------
async function carregarUF(uf) {
  if (estado.uf === uf) return;
  carregando(true);
  try {
    estado.dados = estado.cache[uf] || (estado.cache[uf] = await getJSON(`dados/${uf}.json`));
    estado.uf = uf;
    montarFiltrosOp();
    desenharSites();
    mostrarResumoUF();
  } catch (e) {
    alert(`Não consegui carregar as antenas de ${uf}. (${e.message})`);
  } finally {
    carregando(false);
  }
}

function siteVisivel(s) {
  const ops = estado.dados.operadoras;
  if (estado.opOff.has(ops[s[2]])) return false;
  return tecsDe(s[3]).some((t) => estado.tecOn.has(t));
}

function desenharSites() {
  camada.clearLayers();
  if (!estado.dados) return;
  const ops = estado.dados.operadoras;
  const marcadores = [];
  for (const s of estado.dados.sites) {
    if (!siteVisivel(s)) continue;
    const op = ops[s[2]];
    const m = L.circleMarker([s[0], s[1]], {
      radius: s[3] & 8 ? 7 : 5,
      color: s[3] & 8 ? "#ffffff" : corOp(op),
      weight: s[3] & 8 ? 2 : 1,
      fillColor: corOp(op),
      fillOpacity: 0.85,
    });
    m.bindPopup(() => popupSite(s, op), {
      autoPan: false, closeButton: false, offset: [0, -4],
      maxWidth: Math.min(300, mapa.getSize().x - 40),
    });
    abrirAoPassarMouse(m);
    marcadores.push(m);
  }
  camada.addLayers(marcadores);
}

// Uma caixa só: abre ao passar o mouse e continua aberta enquanto o mouse
// estiver na antena ou dentro da caixa (para dar tempo de clicar nos links).
let fecharTimer = null;
function abrirAoPassarMouse(m) {
  const cancelar = () => { clearTimeout(fecharTimer); fecharTimer = null; };
  const agendarFechar = () => { cancelar(); fecharTimer = setTimeout(() => m.closePopup(), 300); };
  m.on("mouseover", () => { cancelar(); m.openPopup(); });
  m.on("mouseout", agendarFechar);
  m.on("popupopen", (e) => {
    const el = e.popup.getElement();
    // perto da borda de cima: abre a caixa para baixo da antena, para não cortar
    const y = mapa.latLngToContainerPoint(m.getLatLng()).y;
    const alto = el.offsetHeight;
    const abaixo = y - alto - 12 < 0;
    el.classList.toggle("abaixo", abaixo);
    // se a caixa passar da borda esquerda/direita, empurra para dentro do mapa
    const x = mapa.latLngToContainerPoint(m.getLatLng()).x;
    const meia = el.offsetWidth / 2, largura = mapa.getSize().x;
    const dx = Math.max(8 + meia - x, Math.min(0, largura - 8 - meia - x));
    el.style.setProperty("--dx", `${-dx}px`);
    e.popup.options.offset = L.point(dx, abaixo ? alto + 14 : -4);
    e.popup.update();
    el.addEventListener("mouseenter", cancelar);
    el.addEventListener("mouseleave", agendarFechar);
  });
}

function popupSite(s, op) {
  const [lat, lon, , tec, faixas, end, bairro, mun, ano] = s;
  const tags = tecsDe(tec).map((t) => `<span class="tag ${t === "5G" ? "g5" : ""}">${t}</span>`).join("");
  const dist = estado.ponto ? `<br>Distância: <b>${fmtDist(distKm(estado.ponto[0], estado.ponto[1], lat, lon))}</b>` : "";
  return `<b style="color:${corOp(op)}">${esc(op)}</b> ${tags}<br>
    ${esc(end)}${bairro ? " – " + esc(bairro) : ""}${mun ? "<br>" + esc(mun) : ""}<br>
    Faixas: ${esc(faixas.split("|").join(", ")) || "—"} MHz${ano ? `<br>Desde ${esc(ano)}` : ""}${dist}
    <div class="links-gm"><a href="${linkGoogle(lat, lon)}" target="_blank" rel="noopener">Abrir no Google Maps ↗</a> · <a href="${linkStreetView(lat, lon)}" target="_blank" rel="noopener">Street View ↗</a></div>`;
}

// ---------- nota do sinal ----------
// Estimativa simples e explicável, de 0 a 10, por operadora.
function notaOperadora(maisPerto, noRaio, tem5g, tem4g) {
  let n = 0;
  if (maisPerto <= 0.3) n += 5;
  else if (maisPerto <= 0.7) n += 4.2;
  else if (maisPerto <= 1.5) n += 3;
  else if (maisPerto <= 3) n += 1.8;
  else if (maisPerto <= 6) n += 0.8;
  n += Math.min(noRaio, 6) * 0.45;   // densidade: até 2,7
  if (tem4g) n += 0.8;
  if (tem5g) n += 1.5;
  return Math.min(10, Math.round(n * 10) / 10);
}

function analisar() {
  if (!estado.ponto || !estado.dados) return;
  const [plat, plon] = estado.ponto;
  const ops = estado.dados.operadoras;
  const por = {};
  for (const s of estado.dados.sites) {
    const tecs = s[3] & [...estado.tecOn].reduce((a, t) => a | Object.fromEntries(TECS)[t], 0);
    if (!tecs) continue;
    // corte rápido antes da conta exata (~0,1 grau ≈ 11 km)
    if (Math.abs(s[0] - plat) > 0.1 || Math.abs(s[1] - plon) > 0.1) continue;
    const op = ops[s[2]];
    const d = distKm(plat, plon, s[0], s[1]);
    const o = (por[op] ||= { perto: Infinity, raio: 0, tec: 0, tec15: 0 });
    o.perto = Math.min(o.perto, d);
    if (d <= estado.raioKm) { o.raio++; o.tec |= tecs; }
    if (d <= 1.5) o.tec15 |= tecs;
  }

  const linhas = Object.entries(por)
    .map(([op, o]) => ({ op, ...o, nota: notaOperadora(o.perto, o.raio, o.tec15 & 8, o.tec15 & 4) }))
    .sort((a, b) => b.nota - a.nota || a.perto - b.perto);

  const tbody = $("#tabela tbody");
  tbody.innerHTML = linhas.length
    ? linhas.map((l) => `<tr>
        <td><span class="bolinha" style="background:${corOp(l.op)}"></span> ${esc(l.op)}</td>
        <td class="nota">${l.nota.toFixed(1).replace(".", ",")}</td>
        <td>${fmtDist(l.perto)}</td>
        <td>${l.raio}</td>
        <td>${tecsDe(l.tec).map((t) => `<span class="tag ${t === "5G" ? "g5" : ""}">${t}</span>`).join("") || "—"}</td>
      </tr>`).join("")
    : `<tr><td colspan="5">Nenhuma antena num raio de ~10 km.</td></tr>`;

  const melhor = linhas[0];
  const geral = melhor ? melhor.nota : 0;
  const frase = geral >= 8 ? "Sinal provavelmente ótimo" : geral >= 6 ? "Sinal provavelmente bom"
    : geral >= 4 ? "Sinal provavelmente razoável" : geral > 0 ? "Sinal provavelmente fraco" : "Sem antenas por perto";
  $("#nota-geral").innerHTML = `<span class="num" style="color:${melhor ? corOp(melhor.op) : "inherit"}">${geral.toFixed(1).replace(".", ",")}</span>
    <span class="txt">${frase}${melhor ? `<br>Melhor opção aqui: <b>${esc(melhor.op)}</b>` : ""}</span>`;
  $("#onde").innerHTML = `${esc(estado.rotulo)}<br><a href="${linkGoogle(plat, plon)}" target="_blank" rel="noopener">Conferir este ponto no Google Maps ↗</a>`;
  $("#resultado").hidden = false;

  if (circuloRaio) circuloRaio.remove();
  circuloRaio = L.circle(estado.ponto, { radius: estado.raioKm * 1000, color: "#3fb68b", weight: 1, fillOpacity: 0.05, interactive: false }).addTo(mapa);
}

// ---------- ponto / busca ----------
const cidadeDe = (a) => a?.city || a?.town || a?.village || a?.municipality || "";
const ufDe = (a) => {
  const iso = a?.["ISO3166-2-lvl4"];
  return iso?.startsWith("BR-") ? iso.slice(3) : UF_POR_NOME[a?.state] || null;
};

async function localDoPonto(lat, lon) {
  const r = await getJSON(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&lat=${lat}&lon=${lon}&accept-language=pt-BR`);
  return { uf: ufDe(r.address), cidade: cidadeDe(r.address) };
}

async function definirPonto(lat, lon, uf, rotulo, cidade = "") {
  estado.ponto = [lat, lon];
  estado.rotulo = rotulo;
  estado.cidade = cidade;
  if (marcadorBusca) marcadorBusca.remove();
  marcadorBusca = L.marker([lat, lon], {
    icon: L.divIcon({ className: "ponto-busca", html: "📍", iconSize: [26, 26], iconAnchor: [13, 24] }),
    zIndexOffset: 1000,
  }).addTo(mapa);
  mapa.setView([lat, lon], Math.max(mapa.getZoom(), 14));
  if (!uf || !cidade) {
    try {
      const l = await localDoPonto(lat, lon);
      uf = uf || l.uf;
      estado.cidade = cidade || l.cidade;
    } catch { /* segue com o que tiver */ }
  }
  if (!uf) { alert("Esse ponto parece estar fora do Brasil."); return; }
  await carregarUF(uf);
  analisar();
}

// Ordem de busca (do mais preciso ao mais simples):
//  1. Google Maps (se houver chave em config.js)
//  2. CEP: AwesomeAPI (coordenada da rua, a mesma posição do Google Maps)
//  3. CEP: BrasilAPI + OpenStreetMap (só para achar o endereço; a coordenada da BrasilAPI
//     costuma ser o centro da cidade, então não é usada)
//  4. Endereço em texto: OpenStreetMap (Nominatim)
const CONFIG = window.RADAR_CONFIG || {};
let googleGeocoder = null;

function carregarGoogle() {
  if (!CONFIG.googleMapsKey) return Promise.resolve(null);
  if (googleGeocoder) return Promise.resolve(googleGeocoder);
  return new Promise((ok) => {
    window.__radarGoogleOk = () => { googleGeocoder = new google.maps.Geocoder(); ok(googleGeocoder); };
    const sc = document.createElement("script");
    sc.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(CONFIG.googleMapsKey)}&language=pt-BR&region=BR&loading=async&callback=__radarGoogleOk`;
    sc.onerror = () => ok(null);
    document.head.append(sc);
  });
}

async function viaGoogle(texto) {
  const g = await carregarGoogle();
  if (!g) return null;
  try {
    const { results } = await g.geocode({ address: texto, componentRestrictions: { country: "BR" } });
    if (!results?.length) return null;
    const x = results[0];
    const comp = (tipo, curto) => x.address_components.find((c) => c.types.includes(tipo))?.[curto ? "short_name" : "long_name"] || "";
    return {
      lat: x.geometry.location.lat(), lon: x.geometry.location.lng(),
      uf: comp("administrative_area_level_1", true),
      cidade: comp("administrative_area_level_2") || comp("locality"),
      rotulo: x.formatted_address,
      fonte: "Google Maps",
    };
  } catch { return null; }
}

async function cepAwesome(cep) {
  try {
    const c = await getJSON(`https://cep.awesomeapi.com.br/json/${cep}`);
    if (!c.lat || !c.lng) return null;
    return {
      lat: +c.lat, lon: +c.lng, uf: c.state, cidade: c.city,
      rotulo: [c.address, c.district?.trim(), `${c.city}-${c.state}`].filter(Boolean).join(", "),
      fonte: "AwesomeAPI",
    };
  } catch { return null; }
}

async function cepBrasilAPI(cep) {
  const c = await getJSON(`https://brasilapi.com.br/api/cep/v1/${cep}`);
  const rotulo = [c.street, c.neighborhood, `${c.city}-${c.state}`].filter(Boolean).join(", ");
  // procura a rua no OpenStreetMap; se não achar, o bairro; por último a cidade
  for (const q of [[c.street, c.neighborhood, c.city, c.state], [c.neighborhood, c.city, c.state], [c.city, c.state]]) {
    const r = await geocodificar(q.filter(Boolean).join(", "));
    if (r && r.uf === c.state) return { ...r, uf: c.state, cidade: c.city, rotulo, aproximado: q.length < 4 };
  }
  return null;
}

async function buscar(texto) {
  const cep = texto.replace(/\D/g, "");
  const ehCep = cep.length === 8 && /^\s*\d{5}-?\d{3}\s*$/.test(texto);
  let r = await viaGoogle(ehCep ? `${cep.slice(0, 5)}-${cep.slice(5)}, Brasil` : texto);
  if (!r && ehCep) r = (await cepAwesome(cep)) || (await cepBrasilAPI(cep));
  if (!r && !ehCep) r = await geocodificar(texto);
  if (!r) throw new Error(ehCep ? "Não achei esse CEP." : "Endereço não encontrado. Tente incluir o bairro e a cidade.");
  const rotulo = `${ehCep ? `CEP ${cep.slice(0, 5)}-${cep.slice(5)} – ` : ""}${r.rotulo}${r.aproximado ? " (posição aproximada)" : ""}`;
  return definirPonto(r.lat, r.lon, r.uf, rotulo, r.cidade);
}

async function geocodificar(q) {
  const lista = await getJSON(`https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=1&countrycodes=br&accept-language=pt-BR&q=${encodeURIComponent(q)}`);
  if (!lista.length) return null;
  const x = lista[0];
  return { lat: +x.lat, lon: +x.lon, uf: ufDe(x.address), cidade: cidadeDe(x.address), rotulo: x.display_name, fonte: "OpenStreetMap" };
}

const linkGoogle = (lat, lon) => `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
const linkStreetView = (lat, lon) => `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lon}`;

$("#busca").addEventListener("submit", async (e) => {
  e.preventDefault();
  const botao = e.submitter || $("#busca button[type=submit]");
  botao.disabled = true;
  try { await buscar($("#q").value.trim()); }
  catch (err) { alert(err.message); }
  finally { botao.disabled = false; }
});

$("#gps").addEventListener("click", () => {
  if (!navigator.geolocation) return alert("Seu navegador não informa a localização.");
  navigator.geolocation.getCurrentPosition(
    (p) => definirPonto(p.coords.latitude, p.coords.longitude, null, "Sua localização"),
    () => alert("Não consegui pegar sua localização."),
    { enableHighAccuracy: true, timeout: 10000 },
  );
});

// ---------- filtros ----------
function chip(texto, cor, ligado, aoClicar) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "chip" + (ligado ? "" : " off");
  b.innerHTML = (cor ? `<span class="bolinha" style="background:${cor}"></span>` : "") + esc(texto);
  b.addEventListener("click", () => { b.classList.toggle("off"); aoClicar(!b.classList.contains("off")); });
  return b;
}

function montarFiltrosTec() {
  const box = $("#f-tec");
  for (const [t] of TECS) {
    box.append(chip(t, null, true, (on) => {
      on ? estado.tecOn.add(t) : estado.tecOn.delete(t);
      desenharSites(); analisar();
    }));
  }
}

function montarFiltrosOp() {
  const box = $("#f-op");
  box.innerHTML = "";
  for (const op of estado.dados.operadoras) {
    box.append(chip(op, corOp(op), !estado.opOff.has(op), (on) => {
      on ? estado.opOff.delete(op) : estado.opOff.add(op);
      desenharSites();
    }));
  }
}

$("#raio").addEventListener("input", (e) => {
  estado.raioKm = +e.target.value;
  $("#raio-v").textContent = `${String(estado.raioKm).replace(".", ",")} km`;
  analisar();
});

// ---------- resumo da UF ----------
function mostrarResumoUF() {
  const r = estado.resumo?.ufs?.[estado.uf];
  if (!r) return;
  $("#resumo-titulo").textContent = `Resumo de ${estado.uf}: ${r.sites.toLocaleString("pt-BR")} antenas`;
  const max = Math.max(...Object.values(r.operadoras).map((o) => o.sites));
  $("#resumo-barras").innerHTML = Object.entries(r.operadoras)
    .sort((a, b) => b[1].sites - a[1].sites)
    .map(([op, o]) => {
      const pct = (o.com5g / o.sites) * 100;
      return `<div class="barra">
        <div class="topo"><span><span class="bolinha" style="background:${corOp(op)}"></span> ${esc(op)}</span>
        <span>${o.sites.toLocaleString("pt-BR")} · ${pct.toFixed(0)}% com 5G</span></div>
        <div class="trilho" style="width:${(o.sites / max) * 100}%">
          <div style="width:${pct}%;background:${corOp(op)}"></div>
          <div class="t4" style="flex:1;background:${corOp(op)}"></div>
        </div></div>`;
    }).join("");
  $("#resumo-uf").hidden = false;
}

// ---------- início ----------
(async function iniciar() {
  montarFiltrosTec();
  try {
    estado.resumo = await getJSON("dados/resumo.json");
    $("#atualizado").textContent = new Date(estado.resumo.atualizado_em + "T12:00").toLocaleDateString("pt-BR");
  } catch { /* sem resumo, segue */ }
  // link direto: ?cep=70040010  ou  ?q=endereço
  const p = new URLSearchParams(location.search);
  const q = p.get("cep") || p.get("q");
  if (q) { $("#q").value = q; buscar(q).catch((e) => alert(e.message)); }
  else await carregarUF("DF");
})();
