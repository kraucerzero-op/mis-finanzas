'use strict';

/* =========================================================
   Mis Finanzas — PWA local (datos en localStorage)
   ========================================================= */

const KEY = 'finanzas-v1';
const MXN = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const money = n => MXN.format(Number(n) || 0);
const MESES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];

const CATEGORIAS = {
  'Comida': '🍔', 'Súper': '🛒', 'Transporte': '🚗', 'Gasolina': '⛽', 'Casa': '🏠',
  'Servicios': '💡', 'Suscripciones': '📺', 'Salud': '💊', 'Ropa': '👕', 'Diversión': '🎉',
  'Educación': '📚', 'Regalos': '🎁', 'Mascotas': '🐶', 'Otros': '📦'
};
const CAT_INGRESO = { 'Sueldo': '💵', 'Extra': '✨', 'Venta': '🏷️', 'Reembolso': '↩️', 'Otros': '📦' };
const FRECUENCIAS = { semanal: 'Semanal', quincenal: 'Quincenal', mensual: 'Mensual' };

/* ---------------- Estado ---------------- */
const defaultState = () => ({
  ingresos: [],     // {id, nombre, monto, frecuencia}
  fijos: [],        // {id, nombre, monto, dia, categoria}
  deudas: [],       // {id, acreedor, saldo, minimo, tasa, dia}
  movimientos: [],  // {id, fecha:'YYYY-MM-DD', tipo:'gasto'|'ingreso'|'abono', monto, categoria, nota, deudaId?}
  ajustes: { vista: 'mes' }
});

let state = load();
let ui = { view: 'resumen', ref: new Date(), filtroCat: '' };

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaultState();
    return Object.assign(defaultState(), JSON.parse(raw));
  } catch { return defaultState(); }
}
function save() { localStorage.setItem(KEY, JSON.stringify(state)); }
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/* ---------------- Utilidades ---------------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hoyISO = () => isoDate(new Date());
const parseISO = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const diasEnMes = (y, m) => new Date(y, m + 1, 0).getDate();

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2200);
}

/* ---------------- Periodo (mes o quincena) ---------------- */
function periodo() {
  const r = ui.ref, y = r.getFullYear(), m = r.getMonth();
  const fin = diasEnMes(y, m);
  if (state.ajustes.vista === 'quincena') {
    const primera = r.getDate() <= 15;
    const desde = primera ? 1 : 16, hasta = primera ? 15 : fin;
    return {
      y, m, desde, hasta, tipo: 'quincena',
      label: `${primera ? '1ª' : '2ª'} quincena · ${MESES[m].slice(0, 3)} ${y}`,
      inicio: new Date(y, m, desde), final: new Date(y, m, hasta)
    };
  }
  return { y, m, desde: 1, hasta: fin, tipo: 'mes', label: `${MESES[m]} ${y}`, inicio: new Date(y, m, 1), final: new Date(y, m, fin) };
}
function moverPeriodo(dir) {
  const r = ui.ref;
  if (state.ajustes.vista === 'quincena') {
    const primera = r.getDate() <= 15;
    if (dir > 0) ui.ref = primera ? new Date(r.getFullYear(), r.getMonth(), 16) : new Date(r.getFullYear(), r.getMonth() + 1, 1);
    else ui.ref = primera ? new Date(r.getFullYear(), r.getMonth() - 1, 16) : new Date(r.getFullYear(), r.getMonth(), 1);
  } else {
    ui.ref = new Date(r.getFullYear(), r.getMonth() + dir, 1);
  }
  render();
}
const enPeriodo = (iso, p) => { const d = parseISO(iso); return d >= p.inicio && d <= p.final; };
// Un pago con "día" del mes cae en el periodo si su día (ajustado a fin de mes) está en el rango
const diaEnPeriodo = (dia, p) => { const d = Math.min(Number(dia) || 1, diasEnMes(p.y, p.m)); return d >= p.desde && d <= p.hasta; };

function ingresoRecurrente(ing, p) {
  const n = Number(ing.monto) || 0;
  const porMes = { semanal: n * 52 / 12, quincenal: n * 2, mensual: n }[ing.frecuencia] ?? n;
  return p.tipo === 'quincena' ? porMes / 2 : porMes;
}

/* ---------------- Cálculos del resumen ---------------- */
// d.inicio = 'YYYY-MM' del primer pago (opcional)
const idxMes = (y, m) => y * 12 + m;
const inicioIdx = d => { if (!d.inicio) return -Infinity; const [y, m] = d.inicio.split('-').map(Number); return idxMes(y, m - 1); };
const deudaIniciada = (d, y, m) => idxMes(y, m) >= inicioIdx(d);
const nombreMes = idx => `${MESES[((idx % 12) + 12) % 12]} ${Math.floor(idx / 12)}`;

// Gastos fijos: mensuales (un pago en su día) o quincenales (presupuesto que se repite cada quincena)
const fijoMensual = f => f.frecuencia === 'quincenal' ? +f.monto * 2 : +f.monto;
const fijoEnPeriodo = (f, p) => f.frecuencia === 'quincenal'
  ? (p.tipo === 'quincena' ? +f.monto : +f.monto * 2)
  : (diaEnPeriodo(f.dia, p) ? +f.monto : 0);

function calcular(p) {
  const ingRec = state.ingresos.reduce((s, i) => s + ingresoRecurrente(i, p), 0);
  const movs = state.movimientos.filter(mv => enPeriodo(mv.fecha, p));
  const ingExtra = movs.filter(mv => mv.tipo === 'ingreso').reduce((s, mv) => s + +mv.monto, 0);
  const porCobrar = movs.filter(mv => mv.tipo === 'ingreso' && mv.fecha > hoyISO()).reduce((s, mv) => s + +mv.monto, 0);
  const fijos = state.fijos.map(f => ({ ...f, monto: fijoEnPeriodo(f, p) })).filter(f => f.monto > 0);
  const totFijos = fijos.reduce((s, f) => s + +f.monto, 0);
  // Deudas: si ya registraste el pago mensual en este periodo cuenta lo pagado;
  // si no, cuenta el pago esperado (solo si la deuda ya empezó y su día cae en el periodo).
  let totDeudas = 0;
  state.deudas.forEach(d => {
    const pagos = movs.filter(mv => mv.tipo === 'abono' && mv.mensual && mv.deudaId === d.id);
    if (pagos.length) totDeudas += pagos.reduce((s, mv) => s + +mv.monto, 0);
    else if (+d.saldo > 0 && deudaIniciada(d, p.y, p.m) && diaEnPeriodo(d.dia, p)) totDeudas += Math.min(+d.minimo, +d.saldo);
  });
  const gastos = movs.filter(mv => mv.tipo === 'gasto');
  const totGastos = gastos.reduce((s, mv) => s + +mv.monto, 0);
  const abonosExtra = movs.filter(mv => mv.tipo === 'abono' && !mv.mensual).reduce((s, mv) => s + +mv.monto, 0);

  const entra = ingRec + ingExtra;
  const sale = totFijos + totDeudas + totGastos + abonosExtra;
  const porCat = {};
  gastos.forEach(g => { porCat[g.categoria] = (porCat[g.categoria] || 0) + +g.monto; });
  fijos.forEach(f => { const c = f.categoria || 'Casa'; porCat[c] = (porCat[c] || 0) + +f.monto; });

  return { ingRec, ingExtra, porCobrar, totFijos, totDeudas, totGastos, abonosExtra, entra, sale, queda: entra - sale, porCat };
}

function proximosPagos(dias = 10) {
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const lista = [];
  const add = (nombre, monto, dia, ico, deuda) => {
    for (let k = 0; k < 2; k++) {
      const y = hoy.getFullYear(), m = hoy.getMonth() + k;
      const d = Math.min(Number(dia) || 1, diasEnMes(y, m));
      const fecha = new Date(y, m, d);
      if (deuda && !deudaIniciada(deuda, fecha.getFullYear(), fecha.getMonth())) continue;
      const diff = Math.round((fecha - hoy) / 86400000);
      if (diff >= 0 && diff <= dias) { lista.push({ nombre, monto, fecha, diff, ico }); break; }
    }
  };
  state.fijos.filter(f => f.frecuencia !== 'quincenal').forEach(f => add(f.nombre, +f.monto, f.dia, CATEGORIAS[f.categoria] || '📌'));
  state.deudas.filter(d => +d.saldo > 0).forEach(d => add(`Pago ${d.acreedor}`, Math.min(+d.minimo, +d.saldo), d.dia, '💳', d));
  return lista.sort((a, b) => a.diff - b.diff);
}

function mesesParaLiquidar(d) {
  const B = +d.saldo, P = +d.minimo, r = (+d.tasa || 0) / 100 / 12;
  if (B <= 0) return 0;
  if (P <= 0) return Infinity;
  if (r === 0) return Math.ceil(B / P);
  if (P <= B * r) return Infinity;
  return Math.ceil(-Math.log(1 - (r * B) / P) / Math.log(1 + r));
}

/* ---------------- Render general ---------------- */
function render() {
  document.querySelectorAll('.nav button').forEach(b => b.classList.toggle('active', b.dataset.view === ui.view));
  const views = { resumen: vResumen, movimientos: vMovimientos, ingresos: vIngresos, fijos: vFijos, deudas: vDeudas, ajustes: vAjustes };
  $('#main').innerHTML = (views[ui.view] || vResumen)();
  $('#fab').style.display = ui.view === 'ajustes' ? 'none' : '';
  window.scrollTo(0, 0);
}

function headPeriodo(titulo) {
  const p = periodo();
  return `
    <div class="head">
      <div><h1>${titulo}</h1></div>
      <div class="period">
        <button data-act="prev" aria-label="Anterior">◀</button>
        <div class="label" style="text-transform:capitalize">${p.label}</div>
        <button data-act="next" aria-label="Siguiente">▶</button>
      </div>
    </div>`;
}

/* ---------------- Vista: Resumen ---------------- */
function vResumen() {
  const p = periodo();
  const c = calcular(p);
  const pct = c.entra > 0 ? Math.min(100, (c.sale / c.entra) * 100) : (c.sale > 0 ? 100 : 0);
  const deudaTotal = state.deudas.reduce((s, d) => s + +d.saldo, 0);
  const cats = Object.entries(c.porCat).sort((a, b) => b[1] - a[1]);
  const maxCat = cats.length ? cats[0][1] : 1;
  const prox = proximosPagos();
  const vacio = !state.ingresos.length && !state.fijos.length && !state.deudas.length && !state.movimientos.length;

  return `
    ${headPeriodo('Resumen')}
    <div style="margin:-8px 0 18px">
      <div class="seg">
        <button data-act="vista" data-v="mes" class="${state.ajustes.vista === 'mes' ? 'on' : ''}">Mes</button>
        <button data-act="vista" data-v="quincena" class="${state.ajustes.vista === 'quincena' ? 'on' : ''}">Quincena</button>
      </div>
    </div>

    ${vacio ? `<div class="panel tip">👋 <b>Bienvenido.</b> Empieza agregando tus <a href="#" data-go="ingresos" style="color:var(--green)">ingresos</a>,
      tus <a href="#" data-go="fijos" style="color:var(--green)">gastos fijos</a> y tus <a href="#" data-go="deudas" style="color:var(--green)">deudas</a>.
      Luego registra lo que gastes con el botón <b>+</b>.</div>` : ''}

    <div class="cards">
      <div class="card"><div class="k">Entra</div><div class="v pos">${money(c.entra)}</div>
        <div class="d">Fijo ${money(c.ingRec)}${c.ingExtra ? ` · extra ${money(c.ingExtra)}` : ''}${c.porCobrar ? ` <span class="warn">(⏳ ${money(c.porCobrar)} por cobrar)</span>` : ''}</div></div>
      <div class="card"><div class="k">Sale</div><div class="v neg">${money(c.sale)}</div>
        <div class="d">Fijos ${money(c.totFijos)} · deudas ${money(c.totDeudas + c.abonosExtra)} · gastos ${money(c.totGastos)}</div></div>
      <div class="card"><div class="k">Te queda</div><div class="v ${c.queda >= 0 ? 'pos' : 'neg'}">${money(c.queda)}</div>
        <div class="d">${c.queda < 0 && c.entra === 0 ? 'Agrega tus ingresos para ver cuánto te queda' : (c.queda < 0 ? '⚠️ Estás gastando más de lo que entra' : 'Disponible para ahorro o abonos')}</div></div>
    </div>

    <div class="panel">
      <div class="bar-top"><b>Usado del ingreso</b><span class="${pct >= 90 ? 'neg' : pct >= 70 ? 'warn' : 'pos'}">${pct.toFixed(0)}%</span></div>
      <div class="meter">
        <i style="width:${c.entra ? (c.totFijos / Math.max(c.entra, c.sale)) * 100 : 0}%;background:var(--blue)"></i>
        <i style="width:${c.entra ? ((c.totDeudas + c.abonosExtra) / Math.max(c.entra, c.sale)) * 100 : 0}%;background:var(--amber)"></i>
        <i style="width:${c.entra ? (c.totGastos / Math.max(c.entra, c.sale)) * 100 : 0}%;background:var(--red)"></i>
      </div>
      <div class="sub">🟦 Fijos &nbsp; 🟧 Deudas &nbsp; 🟥 Gastos variables</div>
    </div>

    <div class="grid2">
      <div class="panel">
        <h3>Gastos por categoría</h3>
        ${cats.length ? cats.map(([cat, v]) => `
          <div class="bar-row">
            <div class="bar-top"><span>${CATEGORIAS[cat] || '📦'} ${esc(cat)}</span><b>${money(v)}</b></div>
            <div class="bar"><i style="width:${(v / maxCat) * 100}%"></i></div>
          </div>`).join('') : '<div class="empty">Sin gastos en este periodo</div>'}
      </div>
      <div class="panel">
        <h3>Próximos pagos (10 días)</h3>
        <div class="list">
          ${prox.length ? prox.map(x => `
            <div class="item">
              <div class="badge">${x.ico}</div>
              <div class="info"><div class="t">${esc(x.nombre)}</div>
                <div class="s ${x.diff <= 2 ? 'warn' : ''}">${x.diff === 0 ? 'Hoy' : x.diff === 1 ? 'Mañana' : `En ${x.diff} días`} · ${x.fecha.getDate()} de ${MESES[x.fecha.getMonth()]}</div></div>
              <div class="amt">${money(x.monto)}</div>
            </div>`).join('') : '<div class="empty">Nada por pagar pronto 🎉</div>'}
        </div>
        ${deudaTotal > 0 ? `<div class="sub" style="margin-top:10px">Deuda total: <b class="neg">${money(deudaTotal)}</b></div>` : ''}
      </div>
    </div>`;
}

/* ---------------- Vista: Movimientos ---------------- */
function vMovimientos() {
  const p = periodo();
  let movs = state.movimientos.filter(mv => enPeriodo(mv.fecha, p));
  if (ui.filtroCat) movs = movs.filter(mv => mv.categoria === ui.filtroCat);
  movs.sort((a, b) => b.fecha.localeCompare(a.fecha) || (b.id > a.id ? 1 : -1));
  const total = movs.reduce((s, mv) => s + (mv.tipo === 'ingreso' ? +mv.monto : -mv.monto), 0);
  const allCats = [...new Set(state.movimientos.map(m => m.categoria))].sort();

  let html = '', ultimo = '';
  movs.forEach(mv => {
    if (mv.fecha !== ultimo) {
      ultimo = mv.fecha;
      const d = parseISO(mv.fecha);
      html += `<div class="day-head">${d.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' })}</div>`;
    }
    const ico = mv.tipo === 'abono' ? '💳' : mv.tipo === 'ingreso' ? (CAT_INGRESO[mv.categoria] || '💵') : (CATEGORIAS[mv.categoria] || '📦');
    const signo = mv.tipo === 'ingreso' ? '+' : '−';
    html += `
      <div class="item">
        <div class="badge">${ico}</div>
        <div class="info"><div class="t">${esc(mv.nota || mv.categoria)}</div><div class="s">${esc(mv.categoria)}${mv.tipo === 'abono' ? (mv.mensual ? ' · pago de deuda' : ' · abono extra') : ''}${mv.fecha > hoyISO() ? ` · <span class="warn">⏳ ${mv.tipo === 'ingreso' ? 'por cobrar' : 'pendiente'}</span>` : ''}</div></div>
        <div class="amt ${mv.tipo === 'ingreso' ? 'pos' : 'neg'}">${signo}${money(mv.monto)}</div>
        <div class="acts">
          ${mv.tipo !== 'abono' ? `<button class="icon-btn" data-act="edit-mov" data-id="${mv.id}" title="Editar">✏️</button>` : ''}
          <button class="icon-btn" data-act="del-mov" data-id="${mv.id}" title="Borrar">🗑️</button>
        </div>
      </div>`;
  });

  return `
    ${headPeriodo('Movimientos')}
    <div class="filters">
      <select data-act="filtro">
        <option value="">Todas las categorías</option>
        ${allCats.map(c => `<option ${c === ui.filtroCat ? 'selected' : ''}>${esc(c)}</option>`).join('')}
      </select>
      <button class="btn sm" data-act="add-ing-mov">+ Ingreso extra</button>
    </div>
    <div class="panel">
      <div class="bar-top" style="margin-bottom:4px"><span class="sub">${movs.length} movimiento(s)</span><b class="${total >= 0 ? 'pos' : 'neg'}">${money(total)}</b></div>
      <div class="list">${html || '<div class="empty">No hay movimientos en este periodo.<br>Usa el botón <b>+</b> para registrar un gasto.</div>'}</div>
    </div>`;
}

/* ---------------- Vista: Ingresos ---------------- */
function vIngresos() {
  const totMes = state.ingresos.reduce((s, i) => s + ingresoRecurrente(i, { tipo: 'mes' }), 0);
  return `
    <div class="head"><div><h1>Ingresos</h1><div class="sub">Lo que te entra de forma regular</div></div>
      <button class="btn primary" data-act="add-ing">+ Agregar</button></div>
    <div class="cards" style="grid-template-columns:1fr 1fr">
      <div class="card"><div class="k">Al mes (aprox.)</div><div class="v pos">${money(totMes)}</div></div>
      <div class="card"><div class="k">Por quincena (aprox.)</div><div class="v pos">${money(totMes / 2)}</div></div>
    </div>
    <div class="panel"><div class="list">
      ${state.ingresos.map(i => `
        <div class="item">
          <div class="badge">💵</div>
          <div class="info"><div class="t">${esc(i.nombre)}</div><div class="s">${FRECUENCIAS[i.frecuencia]}</div></div>
          <div class="amt pos">${money(i.monto)}</div>
          <div class="acts">
            <button class="icon-btn" data-act="edit-ing" data-id="${i.id}">✏️</button>
            <button class="icon-btn" data-act="del-ing" data-id="${i.id}">🗑️</button>
          </div>
        </div>`).join('') || '<div class="empty">Agrega tu sueldo u otros ingresos fijos</div>'}
    </div></div>
    <p class="tip">💡 Los ingresos que no son regulares (una venta, un bono) regístralos como <b>Ingreso extra</b> en Movimientos.</p>`;
}

/* ---------------- Vista: Gastos fijos ---------------- */
function vFijos() {
  const tot = state.fijos.reduce((s, f) => s + fijoMensual(f), 0);
  const lista = [...state.fijos].sort((a, b) => (a.frecuencia === 'quincenal') - (b.frecuencia === 'quincenal') || a.dia - b.dia);
  return `
    <div class="head"><div><h1>Gastos fijos</h1><div class="sub">Renta, servicios, suscripciones…</div></div>
      <button class="btn primary" data-act="add-fijo">+ Agregar</button></div>
    <div class="cards" style="grid-template-columns:1fr 1fr">
      <div class="card"><div class="k">Total al mes</div><div class="v neg">${money(tot)}</div></div>
      <div class="card"><div class="k">Cantidad</div><div class="v">${state.fijos.length}</div></div>
    </div>
    <div class="panel"><div class="list">
      ${lista.map(f => `
        <div class="item">
          <div class="badge">${CATEGORIAS[f.categoria] || '📌'}</div>
          <div class="info"><div class="t">${esc(f.nombre)}</div><div class="s">${f.frecuencia === 'quincenal' ? 'Cada quincena' : `Día ${f.dia} de cada mes`} · ${esc(f.categoria)}</div></div>
          <div class="amt neg">${money(f.monto)}${f.frecuencia === 'quincenal' ? '<div class="s" style="text-align:right">/quincena</div>' : ''}</div>
          <div class="acts">
            <button class="icon-btn" data-act="edit-fijo" data-id="${f.id}">✏️</button>
            <button class="icon-btn" data-act="del-fijo" data-id="${f.id}">🗑️</button>
          </div>
        </div>`).join('') || '<div class="empty">Agrega lo que pagas cada mes sin falta</div>'}
    </div></div>`;
}

/* ---------------- Vista: Deudas ---------------- */
function vDeudas() {
  const tot = state.deudas.reduce((s, d) => s + +d.saldo, 0);
  const minimos = state.deudas.filter(d => +d.saldo > 0).reduce((s, d) => s + Math.min(+d.minimo, +d.saldo), 0);
  // Avalancha: mayor tasa primero. Bola de nieve: menor saldo primero.
  const activas = state.deudas.filter(d => +d.saldo > 0);
  const avalancha = [...activas].sort((a, b) => b.tasa - a.tasa)[0];
  const bola = [...activas].sort((a, b) => a.saldo - b.saldo)[0];

  return `
    <div class="head"><div><h1>Deudas</h1><div class="sub">Tarjetas, préstamos, a meses…</div></div>
      <button class="btn primary" data-act="add-deuda">+ Agregar</button></div>
    <div class="cards" style="grid-template-columns:1fr 1fr">
      <div class="card"><div class="k">Deuda total</div><div class="v neg">${money(tot)}</div></div>
      <div class="card"><div class="k">Pagos mensuales</div><div class="v warn">${money(minimos)}</div></div>
    </div>
    <div class="panel"><div class="list">
      ${state.deudas.map(d => {
        const meses = mesesParaLiquidar(d);
        const hoy = new Date();
        const inicio = Math.max(inicioIdx(d), idxMes(hoy.getFullYear(), hoy.getMonth()));
        const futura = inicioIdx(d) > idxMes(hoy.getFullYear(), hoy.getMonth());
        const txt = +d.saldo <= 0 ? '✅ Liquidada' : meses === Infinity ? '⚠️ Con el mínimo nunca la terminas'
          : `${meses} pago(s) · terminas en ${nombreMes(inicio + meses - 1)}`;
        return `
        <div class="item">
          <div class="badge">💳</div>
          <div class="info"><div class="t">${esc(d.acreedor)}</div>
            <div class="s">Pago ${money(d.minimo)} · día ${d.dia} · ${d.tasa || 0}% anual</div>
            ${futura ? `<div class="s warn">Primer pago: ${d.dia} de ${nombreMes(inicioIdx(d))}</div>` : ''}
            <div class="s ${meses === Infinity ? 'neg' : ''}">${txt}</div></div>
          <div class="amt neg">${money(d.saldo)}</div>
          <div class="acts">
            ${+d.saldo > 0 ? `<button class="icon-btn" data-act="abonar" data-id="${d.id}" title="Registrar pago">💸</button>` : ''}
            <button class="icon-btn" data-act="edit-deuda" data-id="${d.id}">✏️</button>
            <button class="icon-btn" data-act="del-deuda" data-id="${d.id}">🗑️</button>
          </div>
        </div>`;
      }).join('') || '<div class="empty">¡Sin deudas registradas! 🎉</div>'}
    </div></div>
    ${activas.length > 1 ? `
    <div class="panel">
      <h3>¿A cuál le meto dinero extra?</h3>
      <p class="tip">Paga siempre el mínimo de todas y el dinero extra mételo a una sola:</p>
      <p class="tip">🏔️ <b>Avalancha</b> (ahorras más en intereses): <b style="color:var(--text)">${esc(avalancha.acreedor)}</b> — ${avalancha.tasa || 0}% anual</p>
      <p class="tip">⛄ <b>Bola de nieve</b> (te motiva ver deudas cerradas): <b style="color:var(--text)">${esc(bola.acreedor)}</b> — ${money(bola.saldo)}</p>
    </div>` : ''}`;
}

/* ---------------- Vista: Ajustes ---------------- */
function vAjustes() {
  const n = state.movimientos.length + state.ingresos.length + state.fijos.length + state.deudas.length;
  return `
    <div class="head"><div><h1>Ajustes</h1><div class="sub">Tus datos se guardan solo en este dispositivo</div></div></div>
    <div class="panel">
      <h3>Respaldo y pasar a otro dispositivo</h3>
      <p class="tip">Exporta un archivo con todos tus datos (${n} registros). Para pasarlos al celular o a la PC, envíate el archivo e impórtalo allá.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn primary" data-act="export">⬇️ Exportar datos</button>
        <button class="btn" data-act="import">⬆️ Importar datos</button>
        <input type="file" id="file-import" accept=".json,application/json" hidden>
      </div>
      <p class="tip" style="margin-top:12px">⚠️ Importar <b>reemplaza</b> todo lo que hay en este dispositivo.</p>
    </div>
    <div class="panel">
      <h3>Instalar como app</h3>
      <p class="tip"><b>PC (Chrome/Edge):</b> ícono de instalar en la barra de direcciones.<br>
      <b>Android (Chrome):</b> menú ⋮ → “Agregar a pantalla principal” / “Instalar app”.<br>
      <b>iPhone (Safari):</b> botón Compartir → “Agregar a inicio”.</p>
    </div>
    <div class="panel">
      <h3>Zona peligrosa</h3>
      <button class="btn danger" data-act="reset">Borrar todos los datos</button>
    </div>
    <p class="sub" style="text-align:center">Mis Finanzas v1.1 · MXN</p>`;
}

/* ---------------- Modal genérico ---------------- */
function abrirModal(titulo, campos, onSave, extraTop = '') {
  $('#modal-title').textContent = titulo;
  $('#modal-body').innerHTML = extraTop + campos.map(campoHTML).join('');
  const dlg = $('#modal');
  const form = $('#modal-form');
  form.onsubmit = e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form).entries());
    const err = onSave(data);
    if (err) { toast(err); return; }
    dlg.close();
    save(); render();
  };
  $('#modal-cancel').onclick = () => dlg.close();
  dlg.showModal();
  const first = form.querySelector('input[name="monto"], input');
  if (first && !matchMedia('(pointer:coarse)').matches) first.focus();
}

function campoHTML(c) {
  if (c.row) return `<div class="row2">${c.row.map(campoHTML).join('')}</div>`;
  if (c.hidden) return `<input type="hidden" name="${c.name}" value="${esc(c.value)}">`;
  let input;
  if (c.options) {
    input = `<select name="${c.name}">${Object.entries(c.options).map(([v, l]) =>
      `<option value="${esc(v)}" ${String(v) === String(c.value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  } else {
    const attrs = c.type === 'money' ? 'type="number" inputmode="decimal" step="0.01" min="0"' :
                  c.type === 'number' ? `type="number" inputmode="numeric" min="${c.min ?? 0}" max="${c.max ?? ''}" step="${c.step ?? 1}"` :
                  `type="${c.type || 'text'}"`;
    input = `<input name="${c.name}" ${attrs} value="${esc(c.value ?? '')}" placeholder="${esc(c.ph || '')}" ${c.req ? 'required' : ''}>`;
  }
  return `<div class="field"><label>${c.label}</label>${input}</div>`;
}

const catOpts = obj => Object.fromEntries(Object.entries(obj).map(([k, ico]) => [k, `${ico} ${k}`]));
const monto = v => { const n = parseFloat(String(v).replace(',', '.')); return isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null; };

/* ---------------- Formularios ---------------- */
function formMovimiento(mv, tipoInicial = 'gasto') {
  const tipo = mv?.tipo || tipoInicial;
  const cats = tipo === 'ingreso' ? CAT_INGRESO : CATEGORIAS;
  const toggle = mv ? '' : `
    <div class="tipo-toggle">
      <button type="button" class="g ${tipo === 'gasto' ? 'on' : ''}" data-tipo="gasto">− Gasto</button>
      <button type="button" class="i ${tipo === 'ingreso' ? 'on' : ''}" data-tipo="ingreso">+ Ingreso</button>
    </div>`;
  abrirModal(mv ? 'Editar movimiento' : (tipo === 'gasto' ? 'Nuevo gasto' : 'Nuevo ingreso extra'), [
    { name: 'monto', label: 'Monto (MXN)', type: 'money', value: mv?.monto, req: true, ph: '0.00' },
    { name: 'categoria', label: 'Categoría', options: catOpts(cats), value: mv?.categoria || Object.keys(cats)[0] },
    { row: [
      { name: 'fecha', label: 'Fecha', type: 'date', value: mv?.fecha || hoyISO(), req: true },
      { name: 'nota', label: 'Nota (opcional)', value: mv?.nota, ph: 'Ej. Tacos' }
    ] }
  ], d => {
    const m = monto(d.monto); if (!m) return 'Escribe un monto válido';
    if (mv) Object.assign(mv, { monto: m, categoria: d.categoria, fecha: d.fecha, nota: d.nota.trim() });
    else state.movimientos.push({ id: uid(), tipo, monto: m, categoria: d.categoria, fecha: d.fecha, nota: d.nota.trim() });
    toast(mv ? 'Movimiento actualizado' : (tipo === 'gasto' ? 'Gasto registrado' : 'Ingreso registrado'));
  }, toggle);

  document.querySelectorAll('.tipo-toggle button').forEach(b => b.onclick = () => {
    const keep = { monto: $('#modal-form [name=monto]').value, fecha: $('#modal-form [name=fecha]').value, nota: $('#modal-form [name=nota]').value };
    $('#modal').close();
    formMovimiento(null, b.dataset.tipo);
    $('#modal-form [name=monto]').value = keep.monto;
    $('#modal-form [name=fecha]').value = keep.fecha;
    $('#modal-form [name=nota]').value = keep.nota;
  });
}

function formIngreso(i) {
  abrirModal(i ? 'Editar ingreso' : 'Nuevo ingreso', [
    { name: 'nombre', label: 'Nombre', value: i?.nombre, req: true, ph: 'Ej. Sueldo' },
    { row: [
      { name: 'monto', label: 'Monto por pago (MXN)', type: 'money', value: i?.monto, req: true },
      { name: 'frecuencia', label: 'Cada cuándo', options: FRECUENCIAS, value: i?.frecuencia || 'quincenal' }
    ] }
  ], d => {
    const m = monto(d.monto); if (!m) return 'Escribe un monto válido';
    const obj = { nombre: d.nombre.trim(), monto: m, frecuencia: d.frecuencia };
    i ? Object.assign(i, obj) : state.ingresos.push({ id: uid(), ...obj });
    toast('Ingreso guardado');
  });
}

function formFijo(f) {
  abrirModal(f ? 'Editar gasto fijo' : 'Nuevo gasto fijo', [
    { name: 'nombre', label: 'Nombre', value: f?.nombre, req: true, ph: 'Ej. Renta, Internet, Netflix' },
    { row: [
      { name: 'monto', label: 'Monto por pago (MXN)', type: 'money', value: f?.monto, req: true },
      { name: 'frecuencia', label: 'Cada cuándo', options: { mensual: 'Mensual', quincenal: 'Cada quincena' }, value: f?.frecuencia || 'mensual' }
    ] },
    { name: 'dia', label: 'Día de pago (solo mensuales)', type: 'number', min: 1, max: 31, value: f?.dia || 1, req: true },
    { name: 'categoria', label: 'Categoría', options: catOpts(CATEGORIAS), value: f?.categoria || 'Servicios' }
  ], d => {
    const m = monto(d.monto); if (!m) return 'Escribe un monto válido';
    const dia = Math.min(31, Math.max(1, parseInt(d.dia) || 1));
    const obj = { nombre: d.nombre.trim(), monto: m, dia, categoria: d.categoria, frecuencia: d.frecuencia === 'quincenal' ? 'quincenal' : 'mensual' };
    f ? Object.assign(f, obj) : state.fijos.push({ id: uid(), ...obj });
    toast('Gasto fijo guardado');
  });
}

function formDeuda(dd) {
  abrirModal(dd ? 'Editar deuda' : 'Nueva deuda', [
    { name: 'acreedor', label: '¿A quién le debes?', value: dd?.acreedor, req: true, ph: 'Ej. Tarjeta BBVA, Coppel, Juan' },
    { row: [
      { name: 'saldo', label: 'Saldo actual (MXN)', type: 'money', value: dd?.saldo, req: true },
      { name: 'minimo', label: 'Pago mensual / mínimo', type: 'money', value: dd?.minimo, req: true }
    ] },
    { row: [
      { name: 'tasa', label: 'Interés anual % (0 si no)', type: 'number', step: '0.01', max: 999, value: dd?.tasa ?? 0 },
      { name: 'dia', label: 'Día límite de pago', type: 'number', min: 1, max: 31, value: dd?.dia || 1, req: true }
    ] },
    { name: 'inicio', label: 'Mes del primer pago (vacío si ya empezaste)', type: 'month', value: dd?.inicio }
  ], d => {
    const saldo = parseFloat(d.saldo), min = monto(d.minimo);
    if (!(saldo >= 0)) return 'Saldo inválido';
    if (!min) return 'Escribe el pago mensual';
    const obj = { acreedor: d.acreedor.trim(), saldo: Math.round(saldo * 100) / 100, minimo: min,
      tasa: Math.max(0, parseFloat(d.tasa) || 0), dia: Math.min(31, Math.max(1, parseInt(d.dia) || 1)),
      inicio: /^\d{4}-\d{2}$/.test(d.inicio) ? d.inicio : '' };
    dd ? Object.assign(dd, obj) : state.deudas.push({ id: uid(), ...obj });
    toast('Deuda guardada');
  });
}

function formAbono(dd) {
  abrirModal(`Pagar a ${dd.acreedor}`, [
    { name: 'clase', label: 'Tipo de pago', options: { mensual: 'Pago del mes', extra: 'Abono extra (adelanto)' }, value: 'mensual' },
    { name: 'monto', label: `Monto (saldo: ${money(dd.saldo)})`, type: 'money', value: Math.min(+dd.minimo, +dd.saldo), req: true },
    { name: 'fecha', label: 'Fecha', type: 'date', value: hoyISO(), req: true }
  ], d => {
    const m = monto(d.monto); if (!m) return 'Escribe un monto válido';
    const real = Math.min(m, +dd.saldo);
    const mensual = d.clase === 'mensual';
    dd.saldo = Math.round((dd.saldo - real) * 100) / 100;
    state.movimientos.push({ id: uid(), tipo: 'abono', mensual, monto: real, categoria: dd.acreedor, fecha: d.fecha,
      nota: `${mensual ? 'Pago mensual' : 'Abono extra'} a ${dd.acreedor}`, deudaId: dd.id });
    toast(dd.saldo <= 0 ? `🎉 ¡Liquidaste ${dd.acreedor}!` : 'Pago registrado');
  }, '<p class="tip" style="margin-top:-6px">Registra aquí cada pago para que baje el saldo.</p>');
}

/* ---------------- Eventos ---------------- */
const find = (arr, id) => state[arr].find(x => x.id === id);
function borrar(arr, id, que) {
  if (!confirm(`¿Borrar ${que}?`)) return;
  const item = find(arr, id);
  // Si se borra un abono, se regresa el saldo a la deuda
  if (arr === 'movimientos' && item?.tipo === 'abono' && item.deudaId) {
    const d = find('deudas', item.deudaId);
    if (d) d.saldo = Math.round((+d.saldo + +item.monto) * 100) / 100;
  }
  state[arr] = state[arr].filter(x => x.id !== id);
  save(); render(); toast('Borrado');
}

document.addEventListener('click', e => {
  const nav = e.target.closest('.nav button');
  if (nav) { ui.view = nav.dataset.view; render(); return; }
  const go = e.target.closest('[data-go]');
  if (go) { e.preventDefault(); ui.view = go.dataset.go; render(); return; }

  const el = e.target.closest('[data-act]');
  if (!el || el.tagName === 'SELECT') return;
  const id = el.dataset.id;
  switch (el.dataset.act) {
    case 'prev': moverPeriodo(-1); break;
    case 'next': moverPeriodo(1); break;
    case 'vista': state.ajustes.vista = el.dataset.v; save(); render(); break;
    case 'add-ing-mov': formMovimiento(null, 'ingreso'); break;
    case 'edit-mov': formMovimiento(find('movimientos', id)); break;
    case 'del-mov': borrar('movimientos', id, 'este movimiento'); break;
    case 'add-ing': formIngreso(); break;
    case 'edit-ing': formIngreso(find('ingresos', id)); break;
    case 'del-ing': borrar('ingresos', id, 'este ingreso'); break;
    case 'add-fijo': formFijo(); break;
    case 'edit-fijo': formFijo(find('fijos', id)); break;
    case 'del-fijo': borrar('fijos', id, 'este gasto fijo'); break;
    case 'add-deuda': formDeuda(); break;
    case 'edit-deuda': formDeuda(find('deudas', id)); break;
    case 'del-deuda': borrar('deudas', id, 'esta deuda'); break;
    case 'abonar': formAbono(find('deudas', id)); break;
    case 'export': exportar(); break;
    case 'import': $('#file-import').click(); break;
    case 'reset':
      if (confirm('¿Borrar TODOS tus datos de este dispositivo? No se puede deshacer.') && confirm('¿Seguro? Te recomiendo exportar antes.')) {
        state = defaultState(); save(); render(); toast('Datos borrados');
      }
      break;
  }
});

document.addEventListener('change', e => {
  if (e.target.matches('[data-act="filtro"]')) { ui.filtroCat = e.target.value; render(); }
  if (e.target.id === 'file-import') importar(e.target.files[0]);
});

$('#fab').addEventListener('click', () => formMovimiento(null, 'gasto'));

/* ---------------- Exportar / Importar ---------------- */
function exportar() {
  const blob = new Blob([JSON.stringify({ app: 'mis-finanzas', version: 1, exportado: new Date().toISOString(), datos: state }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `finanzas-${hoyISO()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast('Archivo exportado');
}
function importar(file) {
  if (!file) return;
  const r = new FileReader();
  r.onload = () => {
    try {
      const j = JSON.parse(r.result);
      const datos = j.datos || j;
      if (!Array.isArray(datos.movimientos) || !Array.isArray(datos.deudas)) throw new Error();
      if (!confirm('Esto reemplazará todos los datos de este dispositivo. ¿Continuar?')) return;
      state = Object.assign(defaultState(), datos);
      save(); render(); toast('Datos importados ✅');
    } catch { toast('Archivo no válido'); }
  };
  r.readAsText(file);
}

/* ---------------- Inicio ---------------- */
render();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
