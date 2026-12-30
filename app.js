'use strict';

/* =========================================================================
   CONFIGURACIÓN Y ESTADO
   ========================================================================= */

/** Clave usada en localStorage para guardar los medicamentos. */
const STORAGE_KEY = 'toma-a-tiempo:v1';

/** Duración (en minutos) de cada evento de toma en el calendario. */
const EVENT_DURATION_MIN = 15;

/** A partir de estos días, el calendario avisa también de que se acaban los recordatorios. */
const LONG_TREATMENT_DAYS = 90;

/** Etiquetas legibles de cada frecuencia. */
const FREQ_LABELS = {
  daily: 'Diaria',
  hours: 'Cada {n} h',
  alternate: 'Días alternos',
  weekly: 'Semanal'
};

/** Días entre una toma y la siguiente de la misma hora. */
const FREQ_STEP = { daily: 1, hours: 1, alternate: 2, weekly: 7 };

/** Duración de los avisos cuando el tratamiento no tiene fecha de fin. */
const ONGOING_DAYS = 365;

/** Nombre del evento de prueba. No se importa como medicina. */
const TEST_NAME = 'Aviso de prueba';

/** iPhone, iPad y Mac abren el archivo de calendario directamente. */
const IS_APPLE = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);

/** Estado de la aplicación: la lista de medicamentos guardados. */
let meds = loadMeds();

/** Id del medicamento que se está editando (null = modo "nuevo"). */
let editingId = null;

/* Referencias a elementos del DOM que usamos a menudo */
const $ = (sel) => document.querySelector(sel);
const form = $('#med-form');
const timesList = $('#times-list');
const listEl = $('#med-list');

/* =========================================================================
   PERSISTENCIA (localStorage)
   Envolvemos lectura y escritura en try/catch: en modo privado o con el
   almacenamiento bloqueado, localStorage puede lanzar errores.
   ========================================================================= */

function loadMeds() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const data = raw ? JSON.parse(raw) : [];
    return Array.isArray(data) ? data.map(cleanMed).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function saveMeds() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(meds));
    return true;
  } catch {
    toast('No se pudo guardar: el navegador no lo permite o no queda espacio. ¿Estás en modo privado?', true);
    return false;
  }
}

/* =========================================================================
   UTILIDADES DE FECHAS
   Trabajamos siempre con fechas "locales" (sin zona horaria) para que una
   toma a las 08:00 sea siempre a las 08:00 en el reloj del usuario.
   ========================================================================= */

/** Convierte "AAAA-MM-DD" en un objeto Date local (a medianoche). */
function parseDate(str) {
  const [y, m, d] = str.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** Convierte un Date en "AAAA-MM-DD". */
function toISODate(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

/** Suma días a una fecha sin modificar la original. */
function addDays(date, days) {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

/** Diferencia en días naturales entre dos fechas (b - a). Inmune a cambios de horario. */
function diffDays(a, b) {
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcB - utcA) / 86400000);
}

/** Normaliza una hora: "24:00" se trata como "00:00". */
function normalizeTime(t) {
  return t === '24:00' ? '00:00' : t;
}

/** Convierte "HH:MM" en minutos desde medianoche. */
function timeToMinutes(t) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

/** Convierte minutos desde medianoche en "HH:MM" (con módulo 24 h). */
function minutesToTime(min) {
  const m = ((min % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Formato de fecha legible en español, ej: "lun, 7 oct". */
function prettyDate(date) {
  return date.toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' });
}

/**
 * Formato "flotante" iCalendar/Google: AAAAMMDDTHHMMSS (sin "Z").
 * Una hora flotante se interpreta en la zona horaria del dispositivo.
 */
function toCalStamp(wall) {
  return wall.replace(/[-:]/g, '');
}

/** Marca de tiempo UTC (obligatoria en DTSTAMP del .ics). */
function toUTCStamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** Zona horaria del dispositivo (ej: "Europe/Madrid"). */
function deviceTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/* =========================================================================
   LÓGICA DE NEGOCIO: CÁLCULO DE TOMAS
   ========================================================================= */

/** Número total de días del tratamiento (incluye inicio y fin). */
function treatmentDays(med) {
  return diffDays(parseDate(med.start), parseDate(med.end)) + 1;
}

/**
 * Cuántas veces se repite cada horario.
 * - Diaria / cada X horas: una vez por día.
 * - Días alternos o semanal: una vez cada 2 o 7 días, redondeando hacia arriba.
 */
function occurrenceCount(med) {
  return Math.ceil(treatmentDays(med) / FREQ_STEP[med.frequency]);
}

/**
 * Devuelve la lista de "series" de un medicamento: una por cada hora de toma.
 * Cada serie tiene su primera fecha/hora y la regla de repetición (RRULE).
 *
 * Detalle para "cada X horas": si la primera toma es a las 08:00 cada 8 h,
 * la toma de las 00:00 pertenece a la NOCHE del primer día, así que la
 * desplazamos al día siguiente para que no aparezca antes de empezar.
 */
function buildSeries(med) {
  const start = parseDate(med.start);
  const firstMin = timeToMinutes(med.times[0]);
  const every = { alternate: 'FREQ=DAILY;INTERVAL=2', weekly: 'FREQ=WEEKLY' }[med.frequency] || 'FREQ=DAILY';
  const rrule = `${every};COUNT=${occurrenceCount(med)}`;

  return med.times.map((time) => {
    const [h, m] = time.split(':').map(Number);
    const offset = med.frequency === 'hours' && timeToMinutes(time) < firstMin ? 1 : 0;
    const begin = addDays(start, offset);
    begin.setHours(h, m, 0, 0);
    return { time, begin, rrule, from: wallTime(med.start, offset, time, 0), to: wallTime(med.start, offset, time, EVENT_DURATION_MIN) };
  });
}

/**
 * Fecha y hora "de pared" (AAAA-MM-DDTHH:MM:00), calculada sin zona horaria:
 * el cambio de hora no puede mover una toma de las 02:30 a las 03:30.
 */
function wallTime(dateStr, addDaysN, time, addMinutes) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  return new Date(Date.UTC(y, mo - 1, d + addDaysN, h, mi + addMinutes)).toISOString().slice(0, 19);
}

/**
 * Series que van al calendario: las tomas y, en tratamientos largos, un aviso
 * el último día. Sin él, los recordatorios dejarían de sonar sin explicación.
 */
function calendarSeries(med) {
  const series = buildSeries(med);
  if (treatmentDays(med) >= LONG_TREATMENT_DAYS) {
    series.push({ time: med.times[0], final: true, rrule: 'FREQ=DAILY;COUNT=1',
      from: wallTime(med.end, 0, med.times[0], 0), to: wallTime(med.end, 0, med.times[0], EVENT_DURATION_MIN) });
  }
  return series;
}

/** Una sola toma: el evento va sin repetición. */
function isSingle(serie) {
  return serie.rrule.endsWith(';COUNT=1');
}

/** Texto de la frecuencia para mostrar en pantalla. */
function frequencyText(med) {
  return FREQ_LABELS[med.frequency].replace('{n}', med.interval);
}

/** Estado del tratamiento respecto a hoy: activo, futuro o finalizado. */
function treatmentStatus(med) {
  const today = parseDate(toISODate(new Date()));
  if (today < parseDate(med.start)) return 'future';
  if (today > addDays(parseDate(med.end), med.frequency === 'hours' ? 1 : 0)) return 'done';
  return 'active';
}

/** Calcula la próxima toma a partir de ahora (o null si ya terminó). */
function nextDose(med) {
  const now = new Date();
  let best = null;
  for (const s of buildSeries(med)) {
    const step = FREQ_STEP[med.frequency];
    const total = occurrenceCount(med);
    // Saltamos directamente a la ocurrencia más cercana a "hoy"
    let i = Math.max(0, Math.floor(diffDays(s.begin, now) / step));
    for (; i < total; i++) {
      const d = addDays(s.begin, i * step);
      if (d > now) { if (!best || d < best) best = d; break; }
    }
  }
  return best;
}

/**
 * "Huella" de los datos que afectan al calendario. Si cambia después de
 * sincronizar, sabemos que los eventos de Google están desactualizados.
 */
function calendarFingerprint(med) {
  return JSON.stringify([med.name, med.dose, med.times, med.frequency, med.interval, med.start, med.end, med.alarm]);
}

/* =========================================================================
   TEXTOS COMUNES DE LOS EVENTOS
   La última línea de la descripción funciona como "marca" para reconocer
   los eventos creados por esta app (también los añadidos con enlace manual).
   ========================================================================= */
const EVENT_MARKER = 'Creado con Toma a Tiempo, de bervo.es.';

function eventTitle(med, serie) {
  if (serie.final) return `Hoy acaban los avisos de ${med.name}`;
  return `${med.name} (${med.dose})`;
}

function eventDescription(med, serie) {
  if (serie.final) {
    return [`Medicamento: ${med.name}`, 'Si sigues con el tratamiento, renueva los avisos en Toma a Tiempo.', '', EVENT_MARKER].join('\n');
  }
  const alarm = Number(med.alarm) > 0 ? `${med.alarm} min antes` : 'a la hora exacta';
  return [
    `Medicamento: ${med.name}`,
    `Dosis: ${med.dose}`,
    `Toma de las ${serie.time} · ${frequencyText(med)}`,
    `Tratamiento: del ${med.start} al ${med.end}`,
    `Aviso: ${alarm}`,
    '',
    EVENT_MARKER
  ].join('\n');
}

/* =========================================================================
   GOOGLE CALENDAR: CONEXIÓN DIRECTA (API oficial)
   - El inicio de sesión usa "Google Identity Services" (script oficial de
     Google). Nos da un token temporal (≈1 h) con permiso SOLO sobre eventos.
   - Con ese token llamamos a la API REST de Google Calendar con fetch().
   - Cada evento lleva propiedades privadas (app + id del medicamento) para
     poder encontrarlo después y borrarlo o sustituirlo.
   ========================================================================= */
const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const GOOGLE_API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const APP_TAG = 'toma-a-tiempo';

/** ID de cliente OAuth público (config.js). Vacío = sin conexión directa. */
const GOOGLE_CLIENT_ID = (window.TOMA_CONFIG && window.TOMA_CONFIG.googleClientId) || '';

let gToken = null;        // Token de acceso actual
let gTokenExpiry = 0;     // Momento (ms) en que caduca
let gTokenClient = null;  // Cliente de Google Identity Services
let gisLoading = null;    // Promesa de carga del script de Google

function getClientId() {
  return GOOGLE_CLIENT_ID;
}

function isGoogleConnected() {
  return !!gToken && Date.now() < gTokenExpiry;
}

/** Carga (una sola vez) el script oficial de inicio de sesión de Google. */
function loadGoogleScript() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (!gisLoading) {
    gisLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = resolve;
      s.onerror = () => { gisLoading = null; reject(new Error('No se pudo cargar el inicio de sesión de Google.')); };
      document.head.appendChild(s);
    });
  }
  return gisLoading;
}

/**
 * Devuelve un token válido. Si no hay (o caducó), abre la ventana de Google.
 * Debe llamarse desde un clic del usuario para que el navegador no bloquee la ventana.
 */
function getGoogleToken() {
  if (isGoogleConnected()) return Promise.resolve(gToken);
  const clientId = getClientId();
  if (!clientId) {
    return Promise.reject(new Error('La conexión con Google no está disponible en esta versión.'));
  }
  if (!googleConsent) return askGoogle();
  return requestToken(clientId);
}

/** Pide el token a Google. Se llama siempre desde un clic, con el script ya cargado. */
function requestToken(clientId) {
  return new Promise((resolve, reject) => {
    gTokenClient = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_SCOPE,
      callback: (resp) => {
        if (resp.error) return reject(new Error('Google no concedió el acceso: ' + resp.error));
        gToken = resp.access_token;
        gTokenExpiry = Date.now() + (Number(resp.expires_in) - 60) * 1000;
        updateGoogleUI();
        resolve(gToken);
      },
      error_callback: (err) => reject(new Error(err?.type === 'popup_closed' ? 'Se cerró la ventana de Google.' : 'No se pudo abrir la ventana de Google.'))
    });
    gTokenClient.requestAccessToken({ prompt: '' });
  });
}

/** Llamada genérica a la API de Calendar con reintento si el token caducó. */
async function gcal(path = '', { method = 'GET', body, query } = {}, retried = false) {
  const token = await getGoogleToken();
  const url = new URL(GOOGLE_API + path);
  Object.entries(query || {}).forEach(([k, v]) => url.searchParams.append(k, v));

  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });

  if (res.status === 401 && !retried) {     // Token caducado: pedimos otro y repetimos
    gToken = null;
    return gcal(path, { method, body, query }, true);
  }
  if (method === 'DELETE' && (res.status === 404 || res.status === 410)) return null; // Ya no existía
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw new Error(detail?.error?.message || `Error de Google Calendar (${res.status})`);
  }
  return res.status === 204 ? null : res.json();
}

/** Lista TODOS los eventos que cumplen un filtro (recorre todas las páginas). */
async function listAllEvents(query) {
  const items = [];
  let pageToken;
  do {
    const page = await gcal('', { query: { ...query, maxResults: '250', ...(pageToken ? { pageToken } : {}) } });
    items.push(...(page.items || []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return items;
}

/** Construye el evento de Google para una hora de toma. */
function googleEventBody(med, serie) {
  const tz = deviceTimeZone();
  return {
    summary: eventTitle(med, serie),
    description: eventDescription(med, serie),
    start: { dateTime: serie.from, timeZone: tz },
    end: { dateTime: serie.to, timeZone: tz },
    ...(isSingle(serie) ? {} : { recurrence: [`RRULE:${serie.rrule}`] }),
    transparency: 'transparent', // No marca la agenda como "ocupado"
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: Number(med.alarm) || 0 }] },
    extendedProperties: { private: medPrivateProps(med) }
  };
}

/**
 * Propiedades privadas del evento. Además de las etiquetas, guardamos una
 * copia del medicamento (JSON) para poder reconstruir la lista en otro
 * dispositivo con «Traer de Google Calendar». Google limita cada valor a
 * 1024 caracteres: si no cabe, la importación lee la descripción del evento.
 */
function medPrivateProps(med) {
  const props = { app: APP_TAG, medId: med.id };
  const copy = JSON.stringify({
    id: med.id, name: med.name, dose: med.dose, times: med.times, frequency: med.frequency,
    interval: med.interval, start: med.start, end: med.end, alarm: med.alarm
  });
  if (copy.length <= 1024) props.med = copy;
  return props;
}

/* =========================================================================
   IMPORTAR DESDE GOOGLE CALENDAR
   Reconstruye la lista de medicamentos a partir de los eventos de la app.
   Así el iPhone (u otro navegador) recupera lo creado en el ordenador.
   ========================================================================= */

/** Convierte un evento de Google en {med, tagged} o null si no se reconoce. */
function medFromEvent(ev) {
  const priv = ev.extendedProperties?.private || {};
  const tagged = !!priv.medId; // Creado por la conexión directa (se puede borrar por id)

  // 1) Camino exacto: copia JSON guardada en el propio evento
  if (priv.med) {
    try {
      const m = JSON.parse(priv.med);
      const clean = cleanMed(m);
      if (clean) return { med: clean, tagged };
    } catch { /* seguimos con la descripción */ }
  }

  // 2) Camino de respaldo: leer la descripción (eventos antiguos o de enlace manual)
  const d = ev.description || '';
  const get = (re) => (d.match(re) || [])[1];
  const name = get(/^Medicamento: (.+)$/m);
  const dose = get(/^Dosis: (.+)$/m);
  const time = get(/^Toma de las (\d{2}:\d{2})/m);
  const freqText = get(/^Toma de las \d{2}:\d{2} · (.+)$/m) || '';
  const period = d.match(/^Tratamiento: del (\d{4}-\d{2}-\d{2}) al (\d{4}-\d{2}-\d{2})$/m);
  if (!name || !dose || !time || !period || name === TEST_NAME) return null;

  const hours = freqText.match(/Cada (\d+) h/);
  const alarm = ev.reminders?.overrides?.[0]?.minutes ?? Number(get(/^Aviso(?: recomendado)?: (\d+) min/m) || 0);
  const med = cleanMed({
      id: priv.medId || null,
      name, dose,
      times: [time],
      frequency: hours ? 'hours' : /alternos/i.test(freqText) ? 'alternate' : /semanal/i.test(freqText) ? 'weekly' : 'daily',
      interval: hours ? Number(hours[1]) : 8,
      start: period[1], end: period[2],
      alarm
  });
  return med && { med, tagged };
}

/** Trae de Google los medicamentos que no estén ya en la lista. Devuelve cuántos añadió. */
async function importFromGoogle() {
  const events = (await findAllAppEvents())
    .sort((a, b) => String(a.start?.dateTime || '').localeCompare(String(b.start?.dateTime || '')));
  const found = new Map(); // clave → { med, tagged }

  for (const ev of events) {
    const parsed = medFromEvent(ev);
    if (!parsed) continue;
    const { med, tagged } = parsed;
    const key = (tagged && med.id) || `${med.name}|${med.dose}|${med.start}`;
    const prev = found.get(key);
    if (prev) {
      // Mismo medicamento en otro evento (otra hora de toma): unimos las horas
      med.times.forEach((t) => { if (!prev.med.times.includes(t)) prev.med.times.push(t); });
    } else {
      found.set(key, { med: { ...med, times: [...med.times] }, tagged });
    }
  }

  const sameAs = (a, b) => a.id && b.id ? a.id === b.id
    : a.name === b.name && a.dose === b.dose && a.start === b.start;
  let added = 0;

  for (const { med, tagged } of found.values()) {
    if (meds.some((m) => sameAs(m, med))) continue; // Ya lo tenemos
    if (!med.id) med.id = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
    if (med.frequency !== 'hours') med.times.sort();
    med.createdAt = new Date().toISOString();
    if (tagged) {
      // Sus eventos llevan el id: la app podrá actualizarlos y borrarlos
      med.gSyncedAt = new Date().toISOString();
      med.gFingerprint = calendarFingerprint(med);
    }
    meds.push(med);
    added++;
  }

  if (added) { saveMeds(); render(); }
  return added;
}

/** Borra del calendario todos los eventos de UN medicamento. Devuelve cuántos. */
async function deleteMedEvents(med, keepIds = []) {
  const events = (await listAllEvents({ privateExtendedProperty: `medId=${med.id}` }))
    .filter((ev) => ev.extendedProperties?.private?.app === APP_TAG && !keepIds.includes(ev.id));
  for (const ev of events) await gcal(`/${encodeURIComponent(ev.id)}`, { method: 'DELETE' });
  return events.length;
}

/**
 * Sustituye los recordatorios de un medicamento. Primero crea los nuevos y solo
 * después borra los anteriores: si algo falla, nadie se queda sin avisos.
 */
async function syncMed(med) {
  const created = [];
  try {
    for (const serie of calendarSeries(med)) {
      created.push((await gcal('', { method: 'POST', body: googleEventBody(med, serie) })).id);
    }
  } catch (err) {
    // Deshacemos lo creado a medias: los avisos anteriores siguen intactos
    for (const id of created) await gcal(`/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
    throw err;
  }
  await deleteMedEvents(med, created);
  // Otra pestaña pudo recargar la lista mientras tanto: marcamos el objeto vigente
  const mark = { gSyncedAt: new Date().toISOString(), gFingerprint: calendarFingerprint(med) };
  Object.assign(med, mark);
  const current = meds.find((m) => m.id === med.id);
  if (current) Object.assign(current, mark);
  saveMeds();
}

/**
 * Busca TODOS los eventos de esta app en el calendario:
 *  1) los creados con la conexión directa (propiedad privada app=toma-a-tiempo);
 *  2) los añadidos a mano con los enlaces (llevan la marca en la descripción).
 * Para el punto 2 comprobamos la marca exacta antes de incluirlos.
 */
async function findAllAppEvents() {
  const byTag = await listAllEvents({ privateExtendedProperty: `app=${APP_TAG}` });
  const byText = (await listAllEvents({ q: EVENT_MARKER }))
    .filter((ev) => (ev.description || '').trim().endsWith(EVENT_MARKER) && medFromEvent(ev));
  const unique = new Map();
  [...byTag, ...byText].forEach((ev) => unique.set(ev.id, ev));
  return [...unique.values()];
}

/* ---------- Acciones de los botones de Google ---------- */

/** Ejecuta una acción larga desactivando el botón mientras dura. */
async function withBusy(btn, label, fn) {
  const original = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = label;
  try {
    await fn();
  } catch (err) {
    toast(err.message || String(err), true);
  } finally {
    btn.disabled = false;
    btn.innerHTML = original;
    updateGoogleUI();
  }
}

async function onGoogleConnect(e) {
  await withBusy(e.currentTarget, 'Conectando…', async () => {
    await getGoogleToken();
    // Primera vez en este dispositivo (lista vacía): recuperamos lo que ya hay en el calendario
    if (meds.length === 0) {
      const added = await importFromGoogle();
      toast(added ? `Conectado. ${added} medicamento(s) recuperados de Google Calendar.` : 'Conectado a Google Calendar.');
    } else {
      toast('Conectado a Google Calendar.');
    }
  });
}

async function onImport(e) {
  await withBusy(e.currentTarget, 'Buscando…', async () => {
    await getGoogleToken();
    const added = await importFromGoogle();
    toast(added
      ? `${added} medicamento(s) recuperados de Google Calendar.`
      : 'No hay medicamentos nuevos en Google Calendar: tu lista ya está al día.');
  });
}

async function onSyncAll(e) {
  if (meds.length === 0) return toast('No hay medicamentos que actualizar.', true);
  if (!confirm(`Se borrarán los recordatorios actuales de tus ${meds.length} medicamento(s) en Google Calendar y se crearán de nuevo con los datos de la app.\n\n¿Continuar?`)) return;
  await withBusy(e.currentTarget, 'Actualizando…', async () => {
    await getGoogleToken();
    for (const med of meds) await syncMed(med);
    render();
    toast(`Calendario actualizado: ${meds.length} medicamento(s).`);
  });
}

async function onDeleteAll(e) {
  const btn = e.currentTarget; // Lo guardamos: tras un await, currentTarget deja de estar disponible
  await withBusy(btn, 'Buscando…', async () => {
    await getGoogleToken();
    const events = await findAllAppEvents();
    if (events.length === 0) return toast('No hay recordatorios de esta app en tu Google Calendar.');
    const names = [...new Set(events.map((ev) => ev.summary))].slice(0, 8).join('\n• ');
    if (!confirm(`Se eliminarán de Google Calendar ${events.length} recordatorio(s) (con todas sus repeticiones):\n\n• ${names}\n\nTus medicamentos seguirán en la app. ¿Eliminar?`)) return;
    btn.textContent = 'Eliminando…';
    for (const ev of events) await gcal(`/${encodeURIComponent(ev.id)}`, { method: 'DELETE' });
    meds.forEach((m) => { delete m.gSyncedAt; delete m.gFingerprint; });
    saveMeds();
    render();
    toast(`${events.length} recordatorio(s) eliminados del calendario.`);
  });
}

/** Refresca el panel de Google según el estado actual. */
function updateGoogleUI() {
  const connected = isGoogleConnected();
  $('#gbar').classList.toggle('hidden', !getClientId());
  $('#g-dot').classList.toggle('on', connected);
  $('#g-status').textContent = connected ? 'Google Calendar: conectado' : 'Google Calendar: sin conectar';
  $('#g-connect').classList.toggle('hidden', connected);
}

/* ---------- Permiso explicado antes de abrir Google ----------
   El script de Google no se carga hasta que la persona abre este aviso. */
let googleConsent = false;

function askGoogle() {
  const dialog = $('#g-dialog');
  const go = $('#g-go');
  go.disabled = true;
  dialog.showModal();
  return new Promise((resolve, reject) => {
    let started = false;
    loadGoogleScript().then(() => { go.disabled = false; }, (err) => { dialog.close(); reject(err); });
    go.onclick = () => {
      started = true;
      googleConsent = true;
      requestToken(getClientId()).then(resolve, reject);
      dialog.close();
    };
    dialog.addEventListener('close', () => { if (!started) reject(new Error('No se conectó con Google.')); }, { once: true });
  });
}

/* =========================================================================
   GOOGLE CALENDAR: ENLACE MANUAL (respaldo si no hay conexión configurada)
   ========================================================================= */
function googleCalendarUrl(med, serie) {
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: eventTitle(med, serie),
    dates: `${toCalStamp(serie.from)}/${toCalStamp(serie.to)}`,
    details: eventDescription(med, serie).replace(/^Aviso: /m, 'Aviso recomendado: '),
    ...(isSingle(serie) ? {} : { recur: `RRULE:${serie.rrule}` }),
    ctz: deviceTimeZone()
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/* =========================================================================
   EXPORTACIÓN iCALENDAR (.ics) para iPhone / Mac / Outlook
   Generamos un archivo RFC 5545 con:
     - Un VEVENT por cada hora de toma.
     - RRULE con la repetición (diaria o cada 2 días) y COUNT.
     - VALARM que avisa X minutos antes.
   ========================================================================= */

/** Escapa texto según RFC 5545 (barra, punto y coma, coma y saltos de línea). */
function icsEscape(text) {
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

/**
 * "Pliega" líneas largas: el estándar exige máx. 75 octetos por línea;
 * las continuaciones empiezan con un espacio. Contamos bytes UTF-8 para no
 * partir caracteres como tildes o emojis.
 */
function icsFold(line) {
  const encoder = new TextEncoder();
  const out = [];
  let current = '';
  let bytes = 0;
  for (const ch of line) {
    const len = encoder.encode(ch).length;
    const limit = out.length === 0 ? 75 : 74; // 74 + el espacio inicial = 75
    if (bytes + len > limit) {
      out.push(current);
      current = '';
      bytes = 0;
    }
    current += ch;
    bytes += len;
  }
  out.push(current);
  return out.join('\r\n ');
}

/** Construye los VEVENT de un medicamento. */
function icsEventsFor(med) {
  const stamp = toUTCStamp(new Date());
  const alarmMin = Number(med.alarm) || 0;

  return calendarSeries(med).flatMap((s, idx) => [
    'BEGIN:VEVENT',
    `UID:${med.id}-${idx}@toma-a-tiempo.bervo.es`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${toCalStamp(s.from)}`,   // Hora flotante = hora local del dispositivo
    `DTEND:${toCalStamp(s.to)}`,
    ...(isSingle(s) ? [] : [`RRULE:${s.rrule}`]),
    `SUMMARY:${icsEscape(eventTitle(med, s))}`,
    `DESCRIPTION:${icsEscape(eventDescription(med, s))}`,
    'CATEGORIES:Medicación',
    'TRANSP:TRANSPARENT',               // No bloquea la agenda como "ocupado"
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${icsEscape(s.final ? eventTitle(med, s) : `Tomar ${med.name}: ${med.dose}`)}`,
    `TRIGGER:${alarmMin > 0 ? `-PT${alarmMin}M` : 'PT0M'}`,
    'END:VALARM',
    'END:VEVENT'
  ]);
}

/** Genera el documento .ics completo para uno o varios medicamentos. */
function buildICS(list) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Bervo//Toma a Tiempo//ES',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:Toma a Tiempo',
    ...list.flatMap(icsEventsFor),
    'END:VCALENDAR'
  ];
  // CRLF es obligatorio en iCalendar
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

/** Descarga el .ics usando un Blob y un enlace temporal. */
function downloadICS(list, filename) {
  const blob = new Blob([buildICS(list)], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Liberamos memoria tras dar tiempo al navegador a iniciar la descarga
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast(IS_APPLE ? 'Pulsa «Agregar» o «Añadir» y cierra la ventana con la X. Si no se abre sola, abre el archivo descargado.'
    : 'Archivo descargado. Ábrelo para añadirlo a tu calendario.', false, 8000);
}

/* ---------- ¿Ha pasado ya al calendario? ----------
   Sin conexión directa no podemos comprobarlo: anotamos que la persona lo envió. */
function markSent(list) {
  list.forEach((m) => { m.sentFp = calendarFingerprint(m); });
  saveMeds();
  list.forEach((m) => {
    const el = listEl.querySelector(`.med[data-id="${m.id}"] .sent`);
    if (!el) return;
    el.closest('.med').classList.add('is-sent');
    el.outerHTML = sentBadge(m);
  });
}

function sentBadge(med) {
  if (med.gSyncedAt || treatmentStatus(med) === 'done') return '<span class="sent"></span>';
  if (!med.sentFp) return '<span class="badge badge-stale sent">Sin avisos todavía</span>';
  return med.sentFp === calendarFingerprint(med)
    ? '<span class="badge badge-sync sent">✓ Enviado al calendario</span>'
    : '<span class="badge badge-stale sent">Avisos sin actualizar</span>';
}

/** Evento único dentro de 3 minutos para comprobar que el calendario avisa. */
function testMed() {
  const d = new Date(Date.now() + 3 * 60000 + 59999);
  const day = toISODate(d);
  return { id: `prueba-${Date.now()}`, name: TEST_NAME, dose: 'si lo ves, funciona', frequency: 'daily', interval: 8,
    times: [minutesToTime(d.getHours() * 60 + d.getMinutes())], start: day, end: day, alarm: 0 };
}

/** Convierte un nombre en algo seguro para un nombre de archivo. */
function slug(text) {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'medicamento';
}

/* =========================================================================
   INTERFAZ: HORARIOS DINÁMICOS EN EL FORMULARIO
   ========================================================================= */

/** Añade un campo de hora a la lista. */
function addTimeInput(value = '') {
  const wrap = document.createElement('div');
  wrap.className = 'time-item';
  wrap.innerHTML = `
    <input type="time" value="${value}" aria-label="Hora de toma ${timesList.children.length + 1}" required>
    <button type="button" class="btn-icon" aria-label="Quitar esta hora" title="Quitar">✕</button>`;

  const input = wrap.querySelector('input');
  // En modo "cada X horas", cambiar la primera hora recalcula las demás
  input.addEventListener('change', () => {
    if (getFrequency() === 'hours' && wrap === timesList.firstElementChild && input.value) updateOtherTimes(input.value);
  });
  wrap.querySelector('button').addEventListener('click', () => {
    if (timesList.children.length > 1) wrap.remove();
    else toast('Debe haber al menos una hora de toma.', true);
  });

  timesList.appendChild(wrap);
  return input;
}

/** Lee todas las horas introducidas (sin vacíos ni duplicados). */
function readTimes() {
  const values = [...timesList.querySelectorAll('input')]
    .map((i) => normalizeTime(i.value))
    .filter(Boolean);
  return [...new Set(values)];
}

/** Rellena la lista de horas con un array de valores. */
function setTimes(values) {
  timesList.innerHTML = '';
  values.forEach((v) => addTimeInput(v));
}

/** Para "cada X horas": calcula todas las tomas del día desde la primera. */
function hourlyTimes(first) {
  const interval = Number($('#interval').value);
  const base = timeToMinutes(first);
  return Array.from({ length: Math.floor(24 / interval) }, (_, i) => minutesToTime(base + i * interval * 60));
}

function regenerateTimes() {
  setTimes(hourlyTimes(timesList.querySelector('input')?.value || '08:00'));
}

/** Recalcula las demás tomas sin tocar la primera, que se está escribiendo. */
function updateOtherTimes(first) {
  const inputs = [...timesList.querySelectorAll('input')];
  hourlyTimes(first).forEach((t, i) => { if (i > 0 && inputs[i]) inputs[i].value = t; });
}

function getFrequency() {
  return form.querySelector('input[name="frequency"]:checked').value;
}
function getEndMode() {
  return form.querySelector('input[name="endMode"]:checked').value;
}

/**
 * Muestra u oculta campos según la frecuencia elegida.
 * Con regenerate=false (al cargar un medicamento para editar) se respetan sus horas.
 */
function onFrequencyChange(regenerate = true) {
  const isHours = getFrequency() === 'hours';
  const wasHours = !$('#interval-field').classList.contains('hidden');
  $('#interval-field').classList.toggle('hidden', !isHours);
  $('#add-time').classList.toggle('hidden', isHours);
  if (regenerate !== false) {
    if (isHours) regenerateTimes();
    // Al dejar «cada X horas» quitamos las tomas calculadas: si no, se guardarían de más
    else if (wasHours) setTimes([timesList.querySelector('input')?.value || '08:00']);
    // Una semana de tratamiento semanal sería una sola toma: proponemos cuatro
    if (getFrequency() === 'weekly' && $('#days').value === '7') $('#days').value = '28';
  }
  updatePeriodSummary();
}

let lastEndMode = 'days';

/** Muestra "Nº de días" o "Fecha de fin" según la opción elegida. */
function onEndModeChange() {
  const mode = getEndMode();
  const byDays = mode === 'days';
  $('#days').classList.toggle('hidden', !byDays);
  $('#end').classList.toggle('hidden', mode !== 'date');
  $('#ongoing-hint').classList.toggle('hidden', mode !== 'ongoing');
  // Al salir de un modo pasamos su valor al otro para que el cambio sea transparente
  const start = $('#start').value;
  if (start && lastEndMode === 'date' && $('#end').value) {
    $('#days').value = Math.max(1, diffDays(parseDate(start), parseDate($('#end').value)) + 1);
  }
  if (start && mode === 'date' && lastEndMode !== 'date') {
    $('#end').value = toISODate(addDays(parseDate(start), Number($('#days').value || 1) - 1));
  }
  lastEndMode = mode;
  updatePeriodSummary();
}

/** Calcula la fecha de fin a partir del formulario. */
function computeEndDate() {
  const start = $('#start').value;
  if (!start) return null;
  if (getEndMode() === 'date') return $('#end').value || null;
  const days = getEndMode() === 'ongoing' ? ONGOING_DAYS : Math.floor(Number($('#days').value));
  return days >= 1 ? toISODate(addDays(parseDate(start), days - 1)) : null;
}

/** Texto de ayuda bajo el periodo: "Del 7 oct al 13 oct · 7 días". */
function updatePeriodSummary() {
  const start = $('#start').value;
  const end = computeEndDate();
  const el = $('#period-summary');
  if (!start || !end || end < start) { el.textContent = ''; return; }
  const days = diffDays(parseDate(start), parseDate(end)) + 1;
  const step = FREQ_STEP[getFrequency()];
  const doseDays = Math.ceil(days / step);
  const extra = step > 1 ? ` · ${doseDays} día${doseDays > 1 ? 's' : ''} de toma` : '';
  el.textContent = `Del ${prettyDate(parseDate(start))} al ${prettyDate(parseDate(end))} · ${days} día${days > 1 ? 's' : ''}${extra}`;
}

/* =========================================================================
   INTERFAZ: MODO EDICIÓN
   ========================================================================= */

/** Carga un medicamento en el formulario para modificarlo. */
function startEdit(med) {
  editingId = med.id;
  lastEndMode = 'date';
  $('#name').value = med.name;
  $('#dose').value = med.dose;
  form.querySelector(`input[name="frequency"][value="${med.frequency}"]`).checked = true;
  $('#interval').value = String(med.interval || 8);
  setTimes(med.times);
  $('#start').value = med.start;
  form.querySelector('input[name="endMode"][value="date"]').checked = true;
  $('#days').value = treatmentDays(med); // Para que onEndModeChange no recalcule otra fecha de fin
  $('#end').value = med.end;
  $('#alarm').value = String(med.alarm);
  onFrequencyChange(false);
  onEndModeChange();

  $('#form-title').textContent = `Editar: ${med.name}`;
  $('#submit-btn').textContent = 'Guardar cambios';
  $('#cancel-edit').classList.remove('hidden');
  $('#edit-hint').textContent = med.gSyncedAt && getClientId()
    ? 'Al guardar, sus avisos en Google Calendar se sustituyen por los nuevos.'
    : 'Los avisos que ya estén en tu calendario no cambian solos: bórralos allí y vuelve a añadirlo.';
  $('#edit-hint').classList.remove('hidden');
  $('#form-card').classList.add('editing');
  $('#form-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('#name').focus({ preventScroll: true });
}

/** Sale del modo edición y deja el formulario limpio. */
function resetForm() {
  editingId = null;
  form.reset();
  lastEndMode = 'days';
  $('#start').value = toISODate(new Date());
  setTimes(['08:00']);
  onFrequencyChange();
  onEndModeChange();
  $('#form-title').textContent = 'Nuevo medicamento';
  $('#submit-btn').textContent = 'Guardar medicamento';
  $('#cancel-edit').classList.add('hidden');
  $('#edit-hint').classList.add('hidden');
  $('#form-card').classList.remove('editing');
}

/* =========================================================================
   INTERFAZ: ENVÍO DEL FORMULARIO (alta o edición)
   ========================================================================= */

async function onSubmit(e) {
  e.preventDefault();

  const name = $('#name').value.trim();
  const dose = $('#dose').value.trim();
  const times = readTimes();
  const start = $('#start').value;
  const end = computeEndDate();

  // Validación con mensajes claros
  $('#name').setAttribute('aria-invalid', String(!name));
  $('#dose').setAttribute('aria-invalid', String(!dose));
  if (!name) return fail('Escribe el nombre del medicamento.', '#name');
  if (!dose) return fail('Indica la dosis.', '#dose');
  const blank = [...timesList.querySelectorAll('input')].find((i) => !i.value);
  if (blank) { blank.focus(); return toast('Completa esa hora o quítala.', true); }
  if (!start) return fail('Elige la fecha de inicio.', '#start');
  if (!end) return fail('Indica la duración o la fecha de fin.');
  if (end < start) return fail('La fecha de fin no puede ser anterior al inicio.', '#end');
  if (diffDays(parseDate(start), parseDate(end)) > 3650) return fail('El tratamiento no puede durar más de 10 años.');

  const frequency = getFrequency();
  const data = {
    name,
    dose,
    // En "cada X horas" respetamos el orden desde la primera toma; si no, ordenamos
    times: frequency === 'hours' ? times : times.sort(),
    frequency,
    interval: Number($('#interval').value),
    start,
    end,
    alarm: Number($('#alarm').value)
  };
  if (!cleanMed(data)) return fail('Revisa las fechas: el año debe tener cuatro cifras.', '#start');

  // ---------- Edición de un medicamento existente ----------
  if (editingId) {
    const med = meds.find((m) => m.id === editingId);
    if (!med) {
      resetForm();
      return toast('Ese medicamento se eliminó en otra pestaña. No se guardaron los cambios.', true);
    }
    const before = { ...med };
    Object.assign(med, data, { updatedAt: new Date().toISOString() });
    if (!saveMeds()) { Object.assign(med, before); return; }
    resetForm();
    render();

    // Si ya estaba en Google Calendar, sustituimos sus recordatorios por los nuevos
    if (med.gSyncedAt && getClientId()) {
      const btn = $('#submit-btn');
      await withBusy(btn, 'Actualizando calendario…', async () => {
        await syncMed(med);
        render();
        toast(`«${med.name}» actualizado también en Google Calendar.`);
      });
    } else {
      toast(`«${med.name}» actualizado. Si ya estaba en tu calendario, borra allí los avisos anteriores y añádelo de nuevo.`, false, 8000);
    }
    return;
  }

  // ---------- Alta de un medicamento nuevo ----------
  const med = {
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2),
    ...data,
    createdAt: new Date().toISOString()
  };
  meds.unshift(med);
  if (!saveMeds()) { meds.shift(); return; } // El formulario sigue relleno
  navigator.storage?.persist?.().catch(() => {}); // Pide al navegador que no borre los datos por falta de espacio
  render();
  resetForm();
  askNextStep(med);
}

/** Guardar no basta: sin pasar al calendario no suena nada. Lo decimos en el momento. */
function askNextStep(med) {
  const dialog = $('#n-dialog');
  $('#nd-text').textContent = `«${med.name}» está en tu lista, pero todavía no te avisará. Los avisos los da tu calendario.`;
  const choose = (action) => {
    dialog.close();
    const card = listEl.querySelector(`.med[data-id="${med.id}"]`);
    card.scrollIntoView({ block: 'center' });
    card.querySelector(`[data-action="${action}"]`).click();
  };
  $('#nd-main').textContent = IS_APPLE ? 'Añadir al calendario' : 'Añadir a Google Calendar';
  $('#nd-other').textContent = IS_APPLE ? 'Uso Google Calendar' : 'Uso otro calendario';
  const google = getClientId() ? 'g-sync' : 'google';
  $('#nd-main').onclick = () => choose(IS_APPLE ? 'ics' : google);
  $('#nd-other').onclick = () => choose(IS_APPLE ? google : 'ics');
  if (!dialog.open) dialog.showModal();
}

function fail(msg, focusSel) {
  toast(msg, true);
  if (focusSel) $(focusSel).focus();
}

/* =========================================================================
   INTERFAZ: LISTADO DE MEDICAMENTOS
   ========================================================================= */

/** Escapa HTML para evitar inyecciones al pintar texto del usuario. */
function esc(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const STATUS_INFO = {
  active: ['badge-active', 'En curso'],
  future: ['badge-future', 'Próximo'],
  done: ['badge-done', 'Finalizado']
};

function nextDoseText(med) {
  const next = nextDose(med);
  return next ? `${prettyDate(next)} a las ${next.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}` : '—';
}

/** Actualiza solo la próxima toma y el estado, sin repintar la lista. */
function refreshNextDoses() {
  listEl.querySelectorAll('.med').forEach((card) => {
    const med = meds.find((m) => m.id === card.dataset.id);
    if (!med) return;
    const [cls, text] = STATUS_INFO[treatmentStatus(med)];
    const next = card.querySelector('.next');
    const badge = card.querySelector('.status');
    if (next.textContent !== nextDoseText(med)) next.textContent = nextDoseText(med);
    if (badge.textContent !== text) { badge.textContent = text; badge.className = `badge status ${cls}`; }
  });
}

function render() {
  $('#count').textContent = meds.length ? `(${meds.length})` : '';
  $('#export-all').classList.toggle('hidden', meds.length < 2);

  if (meds.length === 0) {
    listEl.innerHTML = `
      <div class="empty">
        <p><strong>Aún no hay medicamentos.</strong><br>Añade el primero con el formulario.</p>
      </div>`;
    return;
  }

  const hasClient = !!getClientId();

  listEl.innerHTML = meds.map((med) => {
    const [badgeClass, badgeText] = STATUS_INFO[treatmentStatus(med)];
    const nextText = nextDoseText(med);

    // Estado respecto a Google Calendar
    const synced = !!med.gSyncedAt;
    const stale = synced && med.gFingerprint !== calendarFingerprint(med);
    const syncBadge = !synced ? ''
      : stale ? '<span class="badge badge-stale">Calendario desactualizado</span>'
      : '<span class="badge badge-sync">✓ En Google Calendar</span>';

    const googleLabel = IS_APPLE ? 'Google Calendar' : 'Añadir a Google Calendar';
    // Botón de Google: conexión directa si está configurada; si no, enlaces manuales
    const googleBtn = hasClient
      ? `<button type="button" class="btn ${IS_APPLE ? 'btn-google' : 'btn-main'} btn-sm" data-action="g-sync">${synced ? 'Actualizar en Google' : googleLabel}</button>
         ${synced ? '<button type="button" class="btn btn-danger-outline btn-sm" data-action="g-remove">Quitar del calendario</button>' : ''}`
      : `<button type="button" class="btn ${IS_APPLE ? 'btn-google' : 'btn-main'} btn-sm" data-action="google" aria-expanded="false">${googleLabel}</button>`;
    const fileBtn = `<button type="button" class="btn ${IS_APPLE ? 'btn-main' : 'btn-apple'} btn-sm" data-action="ics">${IS_APPLE ? 'Añadir al calendario' : 'Otro calendario'}</button>`;

    return `
      <article class="med${med.sentFp === calendarFingerprint(med) ? ' is-sent' : ''}" data-id="${med.id}">
        <div class="med-head">
          <div>
            <h3 class="med-name">${esc(med.name)}</h3>
            <div class="med-dose">${esc(med.dose)}</div>
          </div>
          <div class="badges">${syncBadge}${sentBadge(med)}<span class="badge status ${badgeClass}">${badgeText}</span></div>
        </div>

        <div class="med-meta">
          <span>${frequencyText(med)}</span>
          <span>${prettyDate(parseDate(med.start))} → ${prettyDate(parseDate(med.end))} (${treatmentDays(med)} d)</span>
          <span>Próxima: <span class="next">${nextText}</span></span>
          <span>Aviso: ${Number(med.alarm) > 0 ? `${med.alarm} min antes` : 'a la hora'}</span>
        </div>

        <div class="chips">${med.times.map((t) => `<span class="chip">${t}</span>`).join('')}</div>

        <div class="med-actions">
          ${IS_APPLE ? fileBtn + googleBtn : googleBtn + fileBtn}
          <span class="spacer"></span>
          <button type="button" class="btn btn-ghost btn-sm" data-action="edit">Editar</button>
          <button type="button" class="btn btn-danger btn-sm" data-action="delete">Eliminar</button>
        </div>

        ${hasClient ? '' : `
        <div class="gpanel hidden">
          <p>Pulsa ${calendarSeries(med).length > 1 ? 'cada botón' : 'el botón'}. En Google, cambia la notificación a <strong>${Number(med.alarm) > 0 ? `${med.alarm} minutos antes` : '0 minutos antes (a la hora)'}</strong> y guarda.</p>
          <div class="links">
            ${calendarSeries(med).map((s) => `
              <a class="btn btn-google btn-sm" target="_blank" rel="noopener noreferrer"
                 href="${esc(googleCalendarUrl(med, s))}">${s.final ? 'Añadir aviso de fin' : `Añadir toma de las ${s.time}`} ↗</a>`).join('')}
          </div>
        </div>`}
      </article>`;
  }).join('');
}

/** Delegación de eventos: un único listener para todos los botones del listado. */
async function onListClick(e) {
  const link = e.target.closest('.gpanel a');
  if (link) {
    // Marcamos cada toma abierta para no saltarse ninguna
    link.classList.add('opened');
    const panel = link.closest('.gpanel');
    const owner = meds.find((m) => m.id === link.closest('.med').dataset.id);
    if (owner && !panel.querySelector('a:not(.opened)')) markSent([owner]);
    return;
  }
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const card = btn.closest('.med');
  const med = meds.find((m) => m.id === card.dataset.id);
  if (!med) return;

  switch (btn.dataset.action) {
    case 'edit':
      startEdit(med);
      break;

    case 'g-sync':
      await withBusy(btn, 'Guardando…', async () => {
        const wasSynced = !!med.gSyncedAt;
        await syncMed(med);
        render();
        toast(wasSynced
          ? `Recordatorios de «${med.name}» sustituidos por los nuevos.`
          : `«${med.name}» añadido a Google Calendar (aviso ${Number(med.alarm) > 0 ? `${med.alarm} min antes` : 'a la hora'}).`);
      });
      break;

    case 'g-remove':
      if (!confirm(`¿Quitar todos los recordatorios de «${med.name}» de Google Calendar?\n(El medicamento sigue en la app.)`)) return;
      await withBusy(btn, 'Quitando…', async () => {
        const n = await deleteMedEvents(med);
        delete med.gSyncedAt;
        delete med.gFingerprint;
        saveMeds();
        render();
        toast(`${n} recordatorio(s) de «${med.name}» eliminados del calendario.`);
      });
      break;

    case 'google': {
      // Modo manual: un panel con un enlace por toma
      const open = card.querySelector('.gpanel').classList.toggle('hidden') === false;
      btn.setAttribute('aria-expanded', String(open));
      break;
    }

    case 'ics':
      downloadICS([med], `${slug(med.name)}.ics`);
      markSent([med]);
      break;

    case 'delete': {
      const alsoCalendar = med.gSyncedAt && getClientId();
      const msg = alsoCalendar
        ? `¿Eliminar «${med.name}»?\n\nTambién se borrarán sus recordatorios de Google Calendar.`
        : `¿Eliminar «${med.name}» de la lista?\n\nSi lo añadiste a tu calendario, sus avisos seguirán sonando hasta que los borres allí.`;
      if (!confirm(msg)) return;
      if (alsoCalendar) {
        let ok = false;
        await withBusy(btn, 'Eliminando…', async () => { await deleteMedEvents(med); ok = true; });
        if (!ok) return; // Si falló Google, no borramos de la app para poder reintentar
      }
      if (editingId === med.id) resetForm();
      card.classList.add('removing');
      setTimeout(() => {
        meds = meds.filter((m) => m.id !== med.id);
        saveMeds();
        render();
        toast(`«${med.name}» eliminado${alsoCalendar ? ' (también del calendario)' : ''}.`);
      }, 200);
      break;
    }
  }
}

/* =========================================================================
   TOASTS (mensajes breves)
   ========================================================================= */
function toast(message, isError = false, ms = isError ? 10000 : 3500) {
  const el = document.createElement('div');
  el.className = 'toast' + (isError ? ' error' : '');
  el.textContent = message;
  el.title = 'Toca para cerrar';
  el.addEventListener('click', () => el.remove());
  $('#toast-zone').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

/* =========================================================================
   DATOS: VALIDACIÓN, COPIA DE SEGURIDAD Y BORRADO
   Todo ocurre en el dispositivo. Ningún dato se envía a Bervo.
   ========================================================================= */

/** Devuelve un medicamento con solo los campos esperados, o null si no es válido. */
function cleanMed(m) {
  if (!m || typeof m !== 'object') return null;
  const isDate = (s) => /^20\d{2}-\d{2}-\d{2}$/.test(s) && toISODate(parseDate(s)) === s;
  const name = String(m.name || '').trim().slice(0, 200);
  const dose = String(m.dose || '').trim().slice(0, 200);
  const times = Array.isArray(m.times) ? m.times.filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)).slice(0, 24) : [];
  if (!name || !dose || !times.length || !isDate(m.start) || !isDate(m.end) || m.end < m.start || diffDays(parseDate(m.start), parseDate(m.end)) > 3650) return null;
  const id = /^[\w-]{1,80}$/.test(m.id || '') ? m.id
    : crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
  const alarm = Number(m.alarm);
  const out = {
    id, name, dose, times,
    frequency: Object.hasOwn(FREQ_STEP, m.frequency) ? m.frequency : 'daily',
    interval: [4, 6, 8, 12, 24].includes(Number(m.interval)) ? Number(m.interval) : 8,
    start: m.start, end: m.end,
    alarm: alarm >= 0 && alarm <= 1440 ? alarm : 0
  };
  ['createdAt', 'updatedAt', 'gSyncedAt', 'gFingerprint', 'sentFp'].forEach((k) => { if (typeof m[k] === 'string') out[k] = m[k]; });
  return out;
}

function saveBackup() {
  if (!meds.length) return toast('Todavía no hay nada que copiar.', true);
  const copy = meds.map(({ gSyncedAt, gFingerprint, sentFp, ...med }) => med);
  const blob = new Blob([JSON.stringify({ app: APP_TAG, version: 1, meds: copy }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `toma-a-tiempo-${toISODate(new Date())}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast('Copia descargada. Guárdala en un lugar privado.');
}

async function loadBackup(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const list = (Array.isArray(data) ? data : data.meds).map(cleanMed).filter(Boolean);
    const date = (m) => m.updatedAt || m.createdAt || '';
    const previous = meds;
    const next = [...meds];
    let changed = 0;
    list.forEach((m) => {
      const i = next.findIndex((x) => x.id === m.id);
      if (i < 0) { next.push(m); changed++; }
      else if (date(m) > date(next[i])) { next[i] = { ...m, gSyncedAt: next[i].gSyncedAt, gFingerprint: next[i].gFingerprint, sentFp: next[i].sentFp }; changed++; }
    });
    meds = next;
    if (!saveMeds()) { meds = previous; return; }
    render();
    toast(changed ? `${changed} medicamento(s) restaurados.` : 'Tu lista ya está al día con esta copia.');
  } catch {
    toast('Ese archivo no es una copia de Toma a Tiempo.', true);
  }
}

function wipeData() {
  if (!confirm('Se borrarán todos los medicamentos de este dispositivo. No se puede deshacer.\n\nLos avisos que ya estén en tu calendario no se borran.\n\n¿Borrar todo?')) return;
  meds = [];
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* sin almacenamiento */ }
  if (gToken) window.google?.accounts?.oauth2?.revoke?.(gToken);
  gToken = null;
  updateGoogleUI();
  resetForm();
  render();
  toast('Todo borrado de este dispositivo.');
}

function initData() {
  $('#backup-save').addEventListener('click', saveBackup);
  $('#backup-load').addEventListener('click', () => $('#backup-file').click());
  $('#backup-file').addEventListener('change', loadBackup);
  $('#wipe').addEventListener('click', wipeData);
  // Si la app está abierta en dos pestañas, ambas muestran la misma lista
  addEventListener('storage', (e) => { if (e.key === STORAGE_KEY || e.key === null) { meds = loadMeds(); render(); } });
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
}

/* =========================================================================
   INSTALACIÓN COMO APP (PWA)
   ========================================================================= */
function initInstall() {
  const btn = $('#install-btn');
  let promptEvent = null;

  if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) btn.classList.add('hidden');
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); promptEvent = e; });
  addEventListener('appinstalled', () => btn.classList.add('hidden'));

  btn.addEventListener('click', async () => {
    if (promptEvent) {
      promptEvent.prompt();
      promptEvent = null;
      return;
    }
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const steps = ios
      ? ['Si ya tienes una lista aquí, pulsa antes «Descargar copia».', 'Abre esta página en Safari.', 'Pulsa el botón Compartir.', 'Elige «Añadir a pantalla de inicio».', 'Abre la app desde su icono. Empieza vacía: usa «Restaurar copia» si la descargaste.']
      : ['Abre esta página en Chrome.', 'Abre el menú del navegador.', 'Elige «Instalar app» o «Añadir a pantalla de inicio».'];
    $('#i-steps').innerHTML = steps.map((s) => `<li>${s}</li>`).join('');
    $('#i-dialog').showModal();
  });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

/* =========================================================================
   INICIALIZACIÓN
   ========================================================================= */
function init() {
  // Valores por defecto
  $('#start').value = toISODate(new Date());
  setTimes(['08:00']);

  // Eventos del formulario
  form.addEventListener('submit', onSubmit);
  $('#cancel-edit').addEventListener('click', resetForm);
  $('#add-time').addEventListener('click', () => addTimeInput('').focus());
  form.querySelectorAll('input[name="frequency"]').forEach((r) => r.addEventListener('change', () => onFrequencyChange()));
  form.querySelectorAll('input[name="endMode"]').forEach((r) => r.addEventListener('change', onEndModeChange));
  $('#interval').addEventListener('change', regenerateTimes);
  ['#start', '#days', '#end'].forEach((s) => $(s).addEventListener('input', updatePeriodSummary));
  ['#name', '#dose'].forEach((s) => $(s).addEventListener('input', (e) => e.target.removeAttribute('aria-invalid')));

  // Eventos del listado
  listEl.addEventListener('click', onListClick);
  $('#export-all').addEventListener('click', () => {
    const current = meds.filter((m) => treatmentStatus(m) !== 'done');
    if (!current.length) return toast('Todos los tratamientos han terminado.', true);
    downloadICS(current, 'medicacion-completa.ics');
    markSent(current);
  });
  $('#help-apple').classList.toggle('hidden', !IS_APPLE);
  $('#nd-apple').classList.toggle('hidden', !IS_APPLE);
  $('#test-main').textContent = IS_APPLE ? 'Probar un aviso' : 'Probar en Google Calendar';
  $('#test-other').textContent = IS_APPLE ? 'Probar en Google Calendar' : 'Probar en otro calendario';
  const testFile = () => downloadICS([testMed()], 'aviso-de-prueba.ics');
  const testGoogle = () => { const m = testMed(); window.open(googleCalendarUrl(m, buildSeries(m)[0]), '_blank', 'noopener'); };
  $('#test-main').addEventListener('click', IS_APPLE ? testFile : testGoogle);
  $('#test-other').addEventListener('click', IS_APPLE ? testGoogle : testFile);

  // Google Calendar
  $('#g-connect').addEventListener('click', onGoogleConnect);
  $('#g-import').addEventListener('click', onImport);
  $('#g-sync-all').addEventListener('click', onSyncAll);
  $('#g-delete-all').addEventListener('click', onDeleteAll);

  // Copia de seguridad e instalación
  initData();
  initInstall();

  updatePeriodSummary();
  updateGoogleUI();
  render();

  // La próxima toma cambia con el tiempo, también al volver a la app
  setInterval(refreshNextDoses, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshNextDoses(); });
}

init();
