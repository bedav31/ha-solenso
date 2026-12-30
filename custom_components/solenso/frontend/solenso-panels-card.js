/*
 * Carte Lovelace « Solenso panneaux » : une cellule par panneau PV, éclairée selon
 * sa propre puissance. Lit les capteurs « Puissance panneau N » de chaque
 * micro-onduleur (ou la puissance du micro-onduleur s'il n'a qu'une entrée PV).
 * Livrée avec l'intégration Solenso (aucune ressource à ajouter à la main).
 */
const CARD_VERSION = "0.3.0";
const DOMAIN = "solenso";

const I18N = {
  fr: {
    today: "Aujourd'hui",
    month: "Ce mois",
    total: "Total",
    updated: (t) => `mis à jour ${t}`,
    asleep: (t) => `en veille depuis ${t}`,
    no_station: "Aucune centrale Solenso trouvée. Ajoutez l'intégration Solenso, puis choisissez la centrale dans les options de la carte.",
    panels: (n) => `${n} panneau${n > 1 ? "x" : ""}`,
    panel: "panneau",
    name: "Panneaux solaires",
    description: "Centrale Solenso : chaque panneau s'éclaire selon sa propre production.",
    f_device: "Centrale",
    f_columns: "Colonnes",
    f_peak: "Puissance crête par panneau (W)",
    f_show_values: "Afficher les watts sur chaque panneau",
    f_name: "Titre",
  },
  en: {
    today: "Today",
    month: "This month",
    total: "Total",
    updated: (t) => `updated ${t}`,
    asleep: (t) => `asleep since ${t}`,
    no_station: "No Solenso station found. Add the Solenso integration, then pick the station in the card options.",
    panels: (n) => `${n} panel${n > 1 ? "s" : ""}`,
    panel: "panel",
    name: "Solar panels",
    description: "Solenso station: each panel lights up with its own output.",
    f_device: "Station",
    f_columns: "Columns",
    f_peak: "Peak power per panel (W)",
    f_show_values: "Show watts on each panel",
    f_name: "Title",
  },
};

const t = (hass) => I18N[(hass?.locale?.language || hass?.language || "en").slice(0, 2)] || I18N.en;

const ident = (device, prefix) =>
  (device.identifiers || []).some(([d, id]) => d === DOMAIN && (prefix ? String(id).startsWith(prefix) : /^\d+$/.test(String(id))));

const naturalSort = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

function findStation(hass, deviceId) {
  const devices = Object.values(hass.devices || {});
  const stations = devices.filter((d) => ident(d));
  const station = (deviceId && hass.devices[deviceId]) || stations[0];
  if (!station) return null;
  const entries = new Set(station.config_entries || []);
  const micros = devices
    .filter((d) => ident(d, "micro_") && (d.config_entries || []).some((e) => entries.has(e)))
    .map((d) => ({ device: d, name: d.name_by_user || d.name || "" }))
    .sort((a, b) => naturalSort(a.name, b.name));

  // Entités de chaque appareil. Les entrées PV (« Puissance panneau N ») partagent la même
  // clé de traduction : leur numéro de port est lu à la fin de l'identifiant d'entité.
  const byDevice = {};
  for (const ent of Object.values(hass.entities || {})) {
    if (ent.platform !== DOMAIN || !ent.device_id || !ent.translation_key) continue;
    const slot = (byDevice[ent.device_id] ||= { entities: {}, ports: [] });
    if (ent.translation_key === "pv_power_port") {
      const port = Number(ent.entity_id.match(/(\d+)$/)?.[1]) || 0;
      slot.ports.push({ port, entity_id: ent.entity_id });
    } else {
      slot.entities[ent.translation_key] = ent.entity_id;
    }
  }
  return {
    device: station,
    name: station.name_by_user || station.name,
    entities: byDevice[station.id]?.entities || {},
    micros: micros.map((m) => ({
      ...m,
      entities: byDevice[m.device.id]?.entities || {},
      ports: [...(byDevice[m.device.id]?.ports || [])].sort((a, b) => a.port - b.port),
    })),
  };
}

const num = (hass, entityId) => {
  if (!entityId) return null;
  const v = parseFloat(hass.states[entityId]?.state);
  return Number.isFinite(v) ? v : null;
};

// Un panneau par entrée PV, dans l'ordre des micro-onduleurs puis des ports.
// Un micro-onduleur sans entrée PV détaillée compte pour un panneau : sa puissance.
// La position de chaque entrée vient de son capteur « Puissance panneau N », à défaut de
// l'attribut « panels » du capteur de puissance de l'onduleur (onduleur à une seule entrée).
function panelsOf(hass, station) {
  const panels = [];
  station.micros.forEach((m, mi) => {
    const attrs = hass.states[m.entities.power]?.attributes || {};
    const layout = new Map((Array.isArray(attrs.panels) ? attrs.panels : []).map((p) => [p.port, p]));
    const at = (port) => layout.get(port) || {};
    const add = (port, entity) => {
      const own = hass.states[entity]?.attributes || {};
      const pos = Number.isInteger(own.layout_row) ? own : at(port);
      panels.push({
        micro: mi,
        port,
        entity,
        power: num(hass, entity),
        row: Number.isInteger(pos.layout_row) ? pos.layout_row : null,
        column: Number.isInteger(pos.layout_column) ? pos.layout_column : null,
        array: pos.layout_array ?? 0,
      });
    };
    if (m.ports.length) {
      for (const p of m.ports) add(p.port, p.entity_id);
    } else if (m.entities.power) {
      add(1, m.entities.power);
    }
  });
  return panels;
}

// Libellé d'une cellule : le nom de l'onduleur, précisé du numéro du panneau si plusieurs.
function panelLabel(tr, station, panels, i) {
  const p = panels[i];
  const m = station.micros[p.micro];
  return panels.some((q, k) => k !== i && q.micro === p.micro) ? `${m.name} · ${tr.panel} ${p.port}` : m.name;
}

function fmt(hass, entityId, fallbackDigits = 1) {
  const st = hass.states[entityId];
  if (!st || st.state === "unavailable" || st.state === "unknown") return { value: "—", unit: "" };
  if (hass.formatEntityState) {
    const full = hass.formatEntityState(st);
    const unit = st.attributes.unit_of_measurement || "";
    if (unit && full.endsWith(unit)) return { value: full.slice(0, -unit.length).trim(), unit };
    return { value: full, unit: "" };
  }
  const v = parseFloat(st.state);
  return {
    value: v.toLocaleString(hass.locale?.language, { maximumFractionDigits: fallbackDigits }),
    unit: st.attributes.unit_of_measurement || "",
  };
}

// Puissance lisible : en watts jusqu'à 999 W, en kilowatts au-delà (1 kW, 1,2 kW).
function fmtW(hass, w) {
  if (w == null || !Number.isFinite(w)) return { value: "—", unit: "" };
  const lang = hass.locale?.language || "en";
  if (Math.abs(w) >= 1000) {
    return {
      value: (w / 1000).toLocaleString(lang, { maximumFractionDigits: 1 }),
      unit: "kW",
    };
  }
  return { value: Math.round(w).toLocaleString(lang), unit: "W" };
}

function relTime(hass, iso) {
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const diff = Math.round((d - Date.now()) / 60000);
  const rtf = new Intl.RelativeTimeFormat(hass.locale?.language || "en", { numeric: "auto" });
  if (Math.abs(diff) < 60) return rtf.format(diff, "minute");
  const sameDay = new Date().toDateString() === d.toDateString();
  return sameDay
    ? d.toLocaleTimeString(hass.locale?.language, { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString(hass.locale?.language, { weekday: "short", hour: "2-digit", minute: "2-digit" });
}

// Couleurs selon la puissance de chaque panneau (peak_power = 100 %).
function cellColor(ratio) {
  const r = Math.max(0, Math.min(1, ratio || 0));

  if (r <= 0) return "#162138";
  if (r < 0.2) return "#E53935";
  if (r < 0.4) return "#FB8C00";
  if (r < 0.6) return "#FDD835";
  if (r < 0.8) return "#7CB342";
  return "#00C853";
}

const STYLE = `
  :host { display: block; }
  ha-card { padding: 16px 16px 14px; overflow: hidden; }
  .head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
  .title { font-size: 1rem; font-weight: 500; color: var(--primary-text-color); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sub { font-size: .8rem; color: var(--secondary-text-color); margin-top: 2px; }
  .power { text-align: right; font-variant-numeric: tabular-nums; cursor: pointer; flex: none; }
  .power .v { font-size: 2rem; font-weight: 300; line-height: 1; color: var(--primary-text-color); letter-spacing: -0.02em; }
  .power .u { font-size: 1rem; color: var(--secondary-text-color); margin-left: 3px; }
  svg { display: block; width: 100%; height: auto; }
  .cell { cursor: pointer; transition: fill .8s ease; outline: none; }
  .cell:focus-visible { stroke: var(--primary-color); stroke-width: 3; }
  .cellv { font-size: 13px; font-variant-numeric: tabular-nums; pointer-events: none; text-anchor: middle; }
  .plate {
    margin-top: 14px; display: grid; grid-template-columns: repeat(3, 1fr);
    border: 1px solid color-mix(in srgb, var(--primary-text-color) 16%, transparent);
    border-radius: 4px;
    background: color-mix(in srgb, var(--primary-text-color) 4%, transparent);
  }
  .plate > div { padding: 8px 10px; cursor: pointer; min-width: 0; }
  .plate > div + div { border-left: 1px solid color-mix(in srgb, var(--primary-text-color) 12%, transparent); }
  .plate dt { font-size: .72rem; color: var(--secondary-text-color); }
  .plate dd { margin: 2px 0 0; font-size: 1rem; font-variant-numeric: tabular-nums; color: var(--primary-text-color); white-space: nowrap; }
  .plate dd small { font-size: .75rem; color: var(--secondary-text-color); margin-left: 2px; }
  .empty { color: var(--secondary-text-color); font-size: .9rem; line-height: 1.4; }
  @media (prefers-reduced-motion: reduce) { .cell { transition: none; } }
`;

class SolensoPanelsCard extends HTMLElement {
  static getConfigForm() {
    return {
      schema: [
        { name: "device_id", selector: { device: { filter: { integration: DOMAIN, model: "Centrale photovoltaïque" } } } },
        { name: "name", selector: { text: {} } },
        {
          type: "grid",
          name: "",
          schema: [
            { name: "columns", selector: { number: { min: 1, max: 16, mode: "box" } } },
            { name: "peak_power", selector: { number: { min: 50, max: 2000, step: 10, mode: "box", unit_of_measurement: "W" } } },
          ],
        },
        { name: "show_values", selector: { boolean: {} } },
      ],
      computeLabel: (s) => {
        const tr = t(document.querySelector("home-assistant")?.hass);
        return tr["f_" + s.name] || s.name;
      },
    };
  }

  static getStubConfig(hass) {
    const station = findStation(hass);
    return station ? { device_id: station.device.id } : {};
  }

  setConfig(config) {
    this._config = { show_values: true, peak_power: 350, ...config };
    this._sig = null;
    if (this._hass) this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
  }

  getCardSize() {
    return 5;
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6, rows: "auto" };
  }

  _moreInfo(entityId) {
    if (!entityId) return;
    this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId }, bubbles: true, composed: true }));
  }

  _autoCols(n) {
    const cols = this._config.columns || (n <= 4 ? n : n <= 8 ? 4 : n <= 16 ? Math.ceil(n / 2) : 8);
    return Math.max(1, Math.min(cols, n));
  }

  // Position réelle du toit : toutes les toitures sur un même plan (coordonnées communes à la
  // centrale, recalées sur le coin haut-gauche de l'ensemble, pour garder la forme en L).
  // Sans position, ou si « columns » est imposé : grille dans l'ordre des micro-onduleurs.
  _placement(panels) {
    if (!panels) return { slots: [{ i: 0, r: 0, c: 0, sep: 0 }], rows: 1, cols: 1, seps: 0 };
    const n = panels.length;
    const slots = [];
    let rows = 0, cols = 0;
    const placed = panels.map((p, i) => ({ i, p })).filter(({ p }) => p.row !== null);
    const useLayout = !this._config.columns && placed.length > 0;
    if (useLayout) {
      const r0 = Math.min(...placed.map(({ p }) => p.row));
      const c0 = Math.min(...placed.map(({ p }) => p.column));
      for (const { i, p } of placed) slots.push({ i, r: p.row - r0, c: p.column - c0, sep: 0 });
      rows = Math.max(...slots.map((s) => s.r)) + 1;
      cols = Math.max(...slots.map((s) => s.c)) + 1;
    }
    // Panneaux sans position (ou tous, si « columns » est imposé) : à la suite, ligne par ligne.
    const rest = panels.map((_, i) => i).filter((i) => !useLayout || panels[i].row === null);
    if (rest.length) {
      const per = useLayout ? Math.max(cols, 1) : this._autoCols(n);
      rest.forEach((i, k) => slots.push({ i, r: rows + Math.floor(k / per), c: k % per, sep: 0 }));
      rows += Math.ceil(rest.length / per);
      cols = Math.max(cols, Math.min(per, rest.length));
    }
    return { slots, rows, cols, seps: 0 };
  }

  _build(station, tr, placement, panels) {
    const root = this.shadowRoot || this.attachShadow({ mode: "open" });
    const cfg = this._config;
    const { slots, rows, cols, seps } = placement;
    const perPanel = panels !== null;

    // Géométrie : cellules portrait, cadre aluminium.
    const W = perPanel ? 64 : 360, H = perPanel ? 96 : 210, G = perPanel ? 5 : 0, F = 7;
    const vw = cols * W + (cols - 1) * G + 2 * F;
    const S = 22; // écart entre deux champs de panneaux
    const vh = rows * H + (rows - 1) * G + seps * S + 2 * F;
    let cells = "";
    for (const { i, r, c, sep } of slots) {
      const x = F + c * (W + G), y = F + r * (H + G) + sep * S;
      const label = perPanel ? panelLabel(tr, station, panels, i) : station.name;
      const lines = perPanel
        ? [1, 2].map((k) => `<line x1="${x + (W * k) / 3}" y1="${y}" x2="${x + (W * k) / 3}" y2="${y + H}"/>`).join("")
        : Array.from({ length: 9 }, (_, k) => `<line x1="${x + (W * (k + 1)) / 10}" y1="${y}" x2="${x + (W * (k + 1)) / 10}" y2="${y + H}"/>`).join("") +
          Array.from({ length: 5 }, (_, k) => `<line x1="${x}" y1="${y + (H * (k + 1)) / 6}" x2="${x + W}" y2="${y + (H * (k + 1)) / 6}"/>`).join("");
      cells += `<g><rect class="cell" data-i="${i}" x="${x}" y="${y}" width="${W}" height="${H}" rx="1.5" tabindex="0" role="button"><title>${label}</title></rect>
        <g stroke="rgba(255,255,255,.14)" stroke-width="${perPanel ? 0.8 : 0.6}" pointer-events="none">${lines}</g>
        ${perPanel && cfg.show_values ? `<text class="cellv" data-i="${i}" x="${x + W / 2}" y="${y + H - 9}"></text>` : ""}</g>`;
    }

    root.innerHTML = `<style>${STYLE}</style>
      <ha-card>
        <div class="head">
          <div style="min-width:0">
            <div class="title"></div>
            <div class="sub"></div>
          </div>
          <div class="power" tabindex="0" role="button"><span class="v"></span><span class="u"></span></div>
        </div>
        <svg viewBox="0 0 ${vw} ${vh}" role="img">
          <defs><linearGradient id="frame" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#d9dde3"/><stop offset="1" stop-color="#9aa2ad"/></linearGradient></defs>
          <rect x="0" y="0" width="${vw}" height="${vh}" rx="5" fill="url(#frame)"/>
          <rect x="${F - 1.5}" y="${F - 1.5}" width="${vw - 2 * F + 3}" height="${vh - 2 * F + 3}" fill="#0c1424"/>
          ${cells}
        </svg>
        <dl class="plate">
          <div data-k="energy_today" role="button" tabindex="0"><dt>${tr.today}</dt><dd></dd></div>
          <div data-k="energy_month" role="button" tabindex="0"><dt>${tr.month}</dt><dd></dd></div>
          <div data-k="energy_total" role="button" tabindex="0"><dt>${tr.total}</dt><dd></dd></div>
        </dl>
      </ha-card>`;

    const activate = (el, fn) => {
      el.addEventListener("click", fn);
      el.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), fn()));
    };
    activate(root.querySelector(".power"), () => this._moreInfo(this._station?.entities.power));
    root.querySelectorAll(".plate > div").forEach((el) => activate(el, () => this._moreInfo(this._station?.entities[el.dataset.k])));
    root.querySelectorAll(".cell").forEach((el) =>
      activate(el, () => {
        const s = this._station;
        const p = this._panels && this._panels[+el.dataset.i];
        this._moreInfo(p ? p.entity : s?.entities.power);
      })
    );
    this._panels = panels;
    this._els = {
      title: root.querySelector(".title"),
      sub: root.querySelector(".sub"),
      v: root.querySelector(".power .v"),
      u: root.querySelector(".power .u"),
      // Indexés par numéro de panneau.
      cells: [...root.querySelectorAll(".cell")].reduce((a, el) => ((a[+el.dataset.i] = el), a), []),
      texts: [...root.querySelectorAll(".cellv")].reduce((a, el) => ((a[+el.dataset.i] = el), a), []),
      plate: [...root.querySelectorAll(".plate dd")],
    };
  }

  _render() {
    const hass = this._hass;
    if (!hass || !this._config) return;
    const tr = t(hass);
    const station = findStation(hass, this._config.device_id);
    this._station = station;

    if (!station) {
      const root = this.shadowRoot || this.attachShadow({ mode: "open" });
      if (this._sig !== "empty") root.innerHTML = `<style>${STYLE}</style><ha-card><div class="empty">${tr.no_station}</div></ha-card>`;
      this._sig = "empty";
      return;
    }

    const cfg = this._config;
    const panels = panelsOf(hass, station);
    const perPanel = panels.length > 0;
    const placement = this._placement(perPanel ? panels : null);
    const sig = [
      station.device.id,
      station.micros.map((m) => m.device.id + m.name).join(","),
      panels.map((p, i) => `${i}:${p.micro}.${p.port}:${p.entity}:${p.row}:${p.column}:${p.array}`).join(","),
      JSON.stringify(this._config),
      tr === I18N.fr,
    ].join("|");
    if (sig !== this._sig) {
      this._build(station, tr, placement, perPanel ? panels : null);
      this._sig = sig;
    }
    const els = this._els;

    els.title.textContent = cfg.name || station.name;
    const power = num(hass, station.entities.power);
    const p = power != null ? fmtW(hass, power) : fmt(hass, station.entities.power, 0);
    els.v.textContent = p.value;
    els.u.textContent = p.unit;

    // Ligne d'état : veille si la puissance est nulle et la dernière remontée ancienne.
    const lastIso = hass.states[station.entities.last_update]?.state;
    const asleep = power === 0 && lastIso && Date.now() - new Date(lastIso) > 60 * 60000;
    const parts = [];
    if (perPanel) parts.push(tr.panels(panels.length));
    if (lastIso && !isNaN(new Date(lastIso))) parts.push(asleep ? tr.asleep(relTime(hass, lastIso)) : tr.updated(relTime(hass, lastIso)));
    els.sub.textContent = parts.join(", ");

    if (perPanel) {
      panels.forEach((p, i) => {
        const w = p.power;
        const ratio = w == null ? 0 : w / (cfg.peak_power || 350);
        els.cells[i]?.setAttribute("fill", cellColor(ratio));
        const pw = fmtW(hass, w);
        const txt = els.texts[i];
        if (txt) {
          txt.textContent = w == null ? "indisponible" : `${pw.value} ${pw.unit}`;
          txt.setAttribute("fill", ratio > 0.55 ? "#0c1424" : "rgba(255,255,255,.92)");
        }
        const title = els.cells[i]?.querySelector("title");
        if (title) title.textContent = `${panelLabel(tr, station, panels, i)}: ${w == null ? "indisponible" : `${pw.value} ${pw.unit}`}`;
      });
    } else {
      const peak = cfg.peak_power || 350;
      els.cells[0]?.setAttribute("fill", cellColor(power == null ? 0 : power / peak));
    }

    ["energy_today", "energy_month", "energy_total"].forEach((k, i) => {
      const f = fmt(hass, station.entities[k]);
      els.plate[i].innerHTML = "";
      els.plate[i].append(f.value);
      if (f.unit) {
        const s = document.createElement("small");
        s.textContent = f.unit;
        els.plate[i].append(s);
      }
    });
  }
}

if (!customElements.get("solenso-panels-card")) {
  customElements.define("solenso-panels-card", SolensoPanelsCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "solenso-panels-card",
    name: "Solenso panneaux",
    description: t(document.querySelector("home-assistant")?.hass).description,
    preview: true,
    documentationURL: "https://github.com/pismache/ha-solenso",
  });
  console.info(`%c SOLENSO-PANELS-CARD %c ${CARD_VERSION} `, "color:#0c1424;background:#56aaff;font-weight:600", "color:#56aaff");
}
