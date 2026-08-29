import * as store from './store.js';
import * as csv from './csv.js';
import * as files from './files.js';
import { prepareImage, estimateFromImage } from './estimate.js';

const $ = id => document.getElementById(id);
const RING_CIRCUMFERENCE = 2 * Math.PI * 52;

const state = {
  date: store.localDate(),
  settings: { ...store.DEFAULT_SETTINGS },
  view: 'today',
  sheet: null,          // { title, onSave } while a sheet is open
  photoURLs: new Map(), // entryId -> object URL, revoked on re-render
};

/* ============================ helpers ============================ */

const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let toastTimer;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

function dayLabel(date) {
  const today = store.localDate();
  if (date === today) return 'Today';
  if (date === store.shiftDate(today, -1)) return 'Yesterday';
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const opts = { weekday: 'short', day: 'numeric', month: 'short' };
  if (dt.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return dt.toLocaleDateString(undefined, opts);
}

function sum(entries) {
  return entries.reduce((t, e) => ({
    calories: t.calories + e.calories,
    protein_g: t.protein_g + e.protein_g,
    carbs_g: t.carbs_g + e.carbs_g,
    fat_g: t.fat_g + e.fat_g,
  }), { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 });
}

/* ============================ Today ============================ */

async function renderToday() {
  const entries = await store.entriesForDate(state.date);
  const totals = sum(entries);
  const { calorieGoal, proteinGoal } = state.settings;

  $('dayTitle').textContent = dayLabel(state.date);
  $('nextDay').style.visibility = state.date >= store.localDate() ? 'hidden' : 'visible';

  // rings
  const setRing = (el, value, goal) => {
    const pct = goal > 0 ? Math.min(value / goal, 1) : 0;
    el.style.strokeDasharray = RING_CIRCUMFERENCE;
    el.style.strokeDashoffset = RING_CIRCUMFERENCE * (1 - pct);
  };
  setRing($('ringCal'), totals.calories, calorieGoal);
  setRing($('ringPro'), totals.protein_g, proteinGoal);

  $('calNow').textContent = totals.calories;
  $('proNow').textContent = totals.protein_g;
  $('calGoalLbl').textContent = `/ ${calorieGoal}`;
  $('proGoalLbl').textContent = `/ ${proteinGoal}`;

  // remaining line
  const calLeft = calorieGoal - totals.calories;
  const proLeft = proteinGoal - totals.protein_g;
  $('remaining').innerHTML = entries.length === 0 ? '' :
    (calLeft >= 0
      ? `<b>${calLeft}</b> kcal left`
      : `<b class="over">${-calLeft}</b> kcal over`) +
    ' &middot; ' +
    (proLeft > 0 ? `<b>${proLeft}g</b> protein to go` : `protein goal hit &#10003;`);

  $('macroStrip').innerHTML = entries.length === 0 ? '' :
    `<span>Carbs ${totals.carbs_g}g</span><span>Fat ${totals.fat_g}g</span>` +
    `<span>${entries.length} item${entries.length === 1 ? '' : 's'}</span>`;

  // entry list
  for (const url of state.photoURLs.values()) URL.revokeObjectURL(url);
  state.photoURLs.clear();

  const list = $('entries');
  if (entries.length === 0) {
    list.innerHTML = `<p class="empty">Nothing logged ${state.date === store.localDate() ? 'yet today' : 'this day'}.<br>
      Tap the camera to estimate from a photo, or + to type it in.</p>`;
    return;
  }

  list.innerHTML = entries.map(e => `
    <button class="entry" data-id="${esc(e.id)}">
      <span class="thumb" data-thumb="${esc(e.id)}">${e.source === 'photo' ? '' : '&#9679;'}</span>
      <span>
        <span class="name">${esc(e.name)}</span>
        <span class="sub">${[e.time, e.serving, e.confidence === 'low' ? 'low confidence' : '']
          .filter(Boolean).map(esc).join(' &middot; ')}</span>
      </span>
      <span class="nums">
        <span class="kc">${e.calories}</span> kcal<br>
        <span class="pg">${e.protein_g}g protein</span>
      </span>
    </button>`).join('');

  // thumbnails load lazily so the list paints immediately
  for (const e of entries.filter(x => x.photo_id)) {
    store.getPhoto(e.photo_id).then(blob => {
      if (!blob) return;
      const holder = list.querySelector(`[data-thumb="${CSS.escape(e.id)}"]`);
      if (!holder) return;
      const url = URL.createObjectURL(blob);
      state.photoURLs.set(e.id, url);
      holder.innerHTML = `<img src="${url}" alt="" style="width:100%;height:100%;object-fit:cover">`;
    });
  }
}

/* ============================ History ============================ */

async function renderHistory() {
  const totals = await store.dailyTotals();
  const dates = [...totals.keys()].sort().reverse();
  const { calorieGoal, proteinGoal } = state.settings;

  if (dates.length === 0) {
    $('histSummary').innerHTML = '';
    $('histList').innerHTML = '<p class="empty">No history yet.</p>';
    return;
  }

  // Averages over logged days only — blank days would drag them to nonsense.
  const recent = dates.slice(0, 7);
  const avgCal = Math.round(recent.reduce((s, d) => s + totals.get(d).calories, 0) / recent.length);
  const avgPro = Math.round(recent.reduce((s, d) => s + totals.get(d).protein_g, 0) / recent.length);
  const hitPro = dates.filter(d => totals.get(d).protein_g >= proteinGoal).length;

  $('histSummary').innerHTML = `
    <div><b>${avgCal}</b><span>avg kcal (7d)</span></div>
    <div><b>${avgPro}</b><span>avg protein (7d)</span></div>
    <div><b>${hitPro}/${dates.length}</b><span>protein goal met</span></div>`;

  $('histList').innerHTML = dates.map(d => {
    const t = totals.get(d);
    const calPct = Math.min(100, calorieGoal ? (t.calories / calorieGoal) * 100 : 0);
    const proPct = Math.min(100, proteinGoal ? (t.protein_g / proteinGoal) * 100 : 0);
    return `
      <button class="histrow" data-date="${esc(d)}">
        <span>
          <span class="d">${esc(dayLabel(d))}</span>
          <span class="bars">
            <span class="bar"><i class="cal" style="width:${calPct}%"></i></span>
            <span class="bar"><i class="pro" style="width:${proPct}%"></i></span>
          </span>
        </span>
        <span class="tot">${t.calories} kcal<br><span class="pg">${t.protein_g}g protein</span></span>
      </button>`;
  }).join('');
}

/* ============================ Settings ============================ */

async function renderSettings() {
  $('goalCal').value = state.settings.calorieGoal;
  $('goalPro').value = state.settings.proteinGoal;
  $('apiKey').value = state.settings.apiKey;
  $('effort').value = state.settings.effort;

  $('fsHint').textContent = files.supportsFileSystem
    ? 'This browser can read and write one CSV file in place — link it once and "Save to linked file" overwrites it every time.'
    : 'Export opens the share sheet: "Save to Files" writes the CSV into Files or iCloud Drive, or send it straight to your coach. Import reads any CSV back in and merges it.';
  $('fsRow').hidden = !files.supportsFileSystem;

  if (files.supportsFileSystem) {
    const handle = await files.linkedFile();
    $('btnSaveFile').hidden = !handle;
    $('linkedFileLbl').textContent = handle ? `Linked file: ${handle.name}` : 'No file linked yet.';
    $('btnLinkFile').textContent = handle ? 'Link a different file' : 'Link a CSV file';
  }

  const est = await store.storageEstimate();
  const entries = await store.allEntries();
  const used = est?.usage ? ` &middot; ${(est.usage / 1048576).toFixed(1)} MB used` : '';
  $('storageInfo').innerHTML = `${entries.length} item${entries.length === 1 ? '' : 's'} stored on this device${used}.`;
}

/* ============================ sheet ============================ */

function openSheet(title, bodyHTML, { onSave, saveLabel = 'Save' } = {}) {
  state.sheet = { onSave };
  $('sheetTitle').textContent = title;
  $('sheetBody').innerHTML = bodyHTML;
  $('sheetSave').textContent = saveLabel;
  $('sheetSave').hidden = !onSave;
  $('sheetSave').disabled = false;
  $('sheet').hidden = false;
  $('scrim').hidden = false;
  $('fabrow').classList.add('hidden');
}

function closeSheet() {
  state.sheet?.onClose?.();
  state.sheet = null;
  $('sheet').hidden = true;
  $('scrim').hidden = true;
  $('fabrow').classList.remove('hidden');
  $('sheetBody').innerHTML = '';
}

/** The editable item rows shared by photo review, manual entry and editing. */
function itemRowHTML(item = {}, { removable = true } = {}) {
  const v = (k, d = '') => esc(item[k] ?? d);
  return `
    <div class="itemcard" data-item>
      <div class="row1">
        <input class="nm" data-f="name" value="${v('name')}" placeholder="Food name" enterkeyhint="done">
        ${removable ? '<button class="del" data-del title="Remove">&times;</button>' : '<span></span>'}
      </div>
      <input class="nm" data-f="serving" value="${v('serving')}" placeholder="Portion (optional)"
             style="margin-top:8px" enterkeyhint="done">
      <div class="grid4">
        <label><span>kcal</span><input data-f="calories" type="number" inputmode="numeric" min="0" value="${v('calories', 0)}"></label>
        <label><span>protein</span><input data-f="protein_g" type="number" inputmode="numeric" min="0" value="${v('protein_g', 0)}"></label>
        <label><span>carbs</span><input data-f="carbs_g" type="number" inputmode="numeric" min="0" value="${v('carbs_g', 0)}"></label>
        <label><span>fat</span><input data-f="fat_g" type="number" inputmode="numeric" min="0" value="${v('fat_g', 0)}"></label>
      </div>
    </div>`;
}

function readItems() {
  return [...$('sheetBody').querySelectorAll('[data-item]')].map(card => {
    const get = f => card.querySelector(`[data-f="${f}"]`)?.value ?? '';
    return {
      name: get('name'), serving: get('serving'),
      calories: get('calories'), protein_g: get('protein_g'),
      carbs_g: get('carbs_g'), fat_g: get('fat_g'),
    };
  }).filter(i => i.name.trim() || Number(i.calories) > 0 || Number(i.protein_g) > 0);
}

function bindSheetTotals() {
  const body = $('sheetBody');
  const update = () => {
    const t = sum(readItems().map(i => ({
      calories: Number(i.calories) || 0, protein_g: Number(i.protein_g) || 0,
      carbs_g: Number(i.carbs_g) || 0, fat_g: Number(i.fat_g) || 0,
    })));
    const el = body.querySelector('[data-totals]');
    if (el) el.innerHTML = `<span>Total</span><b>${t.calories} kcal &middot; ${t.protein_g}g protein</b>`;
  };
  body.addEventListener('input', update);
  body.addEventListener('click', e => {
    if (e.target.closest('[data-del]')) { e.target.closest('[data-item]').remove(); update(); }
    if (e.target.closest('[data-addmore]')) {
      e.target.closest('[data-addmore]').insertAdjacentHTML('beforebegin', itemRowHTML());
      update();
    }
  });
  update();
}

/* ============================ add / edit flows ============================ */

function sheetShellHTML({ preview = '', notice = '', items }) {
  return `
    ${preview}
    ${notice}
    ${items.map(i => itemRowHTML(i)).join('')}
    <button class="addmore" data-addmore>+ Add another item</button>
    <div class="totline" data-totals></div>`;
}

async function saveItems(items, { photoBlob, confidence, notes }) {
  const photoId = photoBlob ? store.newId() : '';
  if (photoBlob) await store.putPhoto(photoId, photoBlob);

  const now = new Date();
  const time = state.date === store.localDate() ? store.localTime(now) : '12:00';

  await store.putEntries(items.map(i => ({
    ...i, date: state.date, time,
    source: photoBlob ? 'photo' : 'manual',
    confidence: photoBlob ? confidence : '',
    notes: photoBlob ? notes : '',
    photo_id: photoId,
  })));
}

async function onPhotoChosen(file) {
  if (!file) return;

  const objectURL = URL.createObjectURL(file);
  openSheet('Estimating', `
    <img class="preview" src="${objectURL}" alt="The photo you took">
    <div class="spin"><i></i><span>Claude is estimating this meal&hellip;</span></div>`);

  const controller = new AbortController();
  state.sheet.onClose = () => { controller.abort(); URL.revokeObjectURL(objectURL); };

  try {
    const image = await prepareImage(file);
    const result = await estimateFromImage(image, {
      apiKey: state.settings.apiKey,
      effort: state.settings.effort,
      signal: controller.signal,
    });

    if (!state.sheet) return; // user cancelled while it was thinking

    if (result.items.length === 0) {
      openSheet('No food found', `
        <img class="preview" src="${objectURL}" alt="The photo you took">
        <div class="notice err">${esc(result.notes || 'Claude could not find any food in that photo.')}</div>
        ${itemRowHTML()}
        <div class="totline" data-totals></div>`, {
        onSave: async () => {
          await saveItems(readItems(), { photoBlob: image.blob, confidence: 'low', notes: '' });
        },
      });
      state.sheet.onClose = () => URL.revokeObjectURL(objectURL);
      bindSheetTotals();
      return;
    }

    const notice = [
      result.confidence === 'low' ? 'Low confidence — worth adjusting these.' : '',
      result.notes,
    ].filter(Boolean).join(' ');

    openSheet('Review estimate', sheetShellHTML({
      preview: `<img class="preview" src="${objectURL}" alt="The photo you took">`,
      notice: notice ? `<div class="notice">${esc(notice)}</div>` : '',
      items: result.items,
    }), {
      onSave: async () => {
        await saveItems(readItems(), {
          photoBlob: image.blob, confidence: result.confidence, notes: result.notes,
        });
      },
    });
    state.sheet.onClose = () => URL.revokeObjectURL(objectURL);
    bindSheetTotals();

  } catch (err) {
    if (err?.name === 'AbortError') return;
    if (!state.sheet) return;
    openSheet('Could not estimate', `
      <div class="notice err">${esc(err.message)}</div>
      <p class="hint">You can still log it by hand:</p>
      ${itemRowHTML()}
      <div class="totline" data-totals></div>`, {
      onSave: async () => { await saveItems(readItems(), { photoBlob: null }); },
    });
    state.sheet.onClose = () => URL.revokeObjectURL(objectURL);
    bindSheetTotals();
  }
}

function openManualEntry() {
  openSheet('Add food', sheetShellHTML({ items: [{}] }), {
    onSave: async () => { await saveItems(readItems(), { photoBlob: null }); },
  });
  bindSheetTotals();
  $('sheetBody').querySelector('[data-f="name"]')?.focus();
}

async function openEditEntry(id) {
  const entry = await store.getEntry(id);
  if (!entry) return;

  const photo = entry.photo_id ? await store.getPhoto(entry.photo_id) : null;
  const url = photo ? URL.createObjectURL(photo) : '';

  openSheet('Edit food', `
    ${url ? `<img class="preview" src="${url}" alt="">` : ''}
    ${entry.notes ? `<div class="notice">${esc(entry.notes)}</div>` : ''}
    ${itemRowHTML(entry, { removable: false })}
    <label class="field" style="grid-template-columns:1fr 130px;margin-top:4px">
      <span>Time</span><input type="time" id="editTime" value="${esc(entry.time)}">
    </label>
    <div class="totline" data-totals></div>
    <button class="btn danger" data-delete style="width:100%;margin-top:14px">Delete this item</button>`, {
    onSave: async () => {
      const [item] = readItems();
      if (!item) { await store.deleteEntry(id); return; }
      await store.putEntry({
        ...entry, ...item,
        time: $('editTime')?.value || entry.time,
      });
    },
  });
  if (url) state.sheet.onClose = () => URL.revokeObjectURL(url);
  bindSheetTotals();

  $('sheetBody').querySelector('[data-delete]').addEventListener('click', async () => {
    await store.deleteEntry(id);
    closeSheet();
    await render();
    toast('Deleted');
  });
}

/* ============================ CSV actions ============================ */

async function exportCSV() {
  const entries = await store.allEntries();
  if (entries.length === 0) return toast('Nothing to export yet.');

  const text = csv.serialize(entries);
  const how = await files.shareOrDownload(text, csv.filename());
  if (how === 'shared') toast(`Shared ${entries.length} items`);
  else if (how === 'downloaded') toast(`Saved ${csv.filename()}`);
}

async function importCSVText(text, sourceLabel) {
  const incoming = csv.parse(text);
  if (incoming.length === 0) return toast('That CSV had no rows.');

  const existing = await store.allEntries();
  const { changed, added, updated, unchanged } = csv.merge(existing, incoming);
  if (changed.length) await store.putEntries(changed);
  await render();

  const parts = [];
  if (added) parts.push(`${added} added`);
  if (updated) parts.push(`${updated} updated`);
  if (unchanged) parts.push(`${unchanged} already had`);
  toast(`${sourceLabel}: ${parts.join(', ') || 'nothing new'}`);
}

async function saveToLinkedFile() {
  const handle = await files.linkedFile();
  if (!handle) return;
  const entries = await store.allEntries();
  await files.writeLinked(handle, csv.serialize(entries));
  toast(`Wrote ${entries.length} items to ${handle.name}`);
}

/* ============================ wiring ============================ */

function switchView(view) {
  state.view = view;
  for (const v of ['today', 'history', 'settings']) $(`view-${v}`).hidden = v !== view;
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === view));
  $('fabrow').classList.toggle('hidden', view !== 'today');
  document.querySelector('.topbar').style.visibility = view === 'today' ? 'visible' : 'hidden';
  render();
}

async function render() {
  if (state.view === 'today') await renderToday();
  else if (state.view === 'history') await renderHistory();
  else await renderSettings();
}

function wire() {
  // tabs & day navigation
  document.querySelectorAll('.tab').forEach(t =>
    t.addEventListener('click', () => switchView(t.dataset.view)));
  $('prevDay').addEventListener('click', () => { state.date = store.shiftDate(state.date, -1); renderToday(); });
  $('nextDay').addEventListener('click', () => {
    if (state.date >= store.localDate()) return;
    state.date = store.shiftDate(state.date, 1);
    renderToday();
  });
  $('dayTitle').addEventListener('click', () => { state.date = store.localDate(); renderToday(); });

  // adding food
  $('photoInput').addEventListener('change', e => {
    const file = e.target.files?.[0];
    e.target.value = ''; // let the same photo be picked twice
    onPhotoChosen(file);
  });
  $('btnManual').addEventListener('click', openManualEntry);

  // lists
  $('entries').addEventListener('click', e => {
    const btn = e.target.closest('.entry');
    if (btn) openEditEntry(btn.dataset.id);
  });
  $('histList').addEventListener('click', e => {
    const row = e.target.closest('.histrow');
    if (!row) return;
    state.date = row.dataset.date;
    switchView('today');
  });

  // sheet
  $('sheetCancel').addEventListener('click', closeSheet);
  $('scrim').addEventListener('click', closeSheet);
  $('sheetSave').addEventListener('click', async () => {
    const handler = state.sheet?.onSave;
    if (!handler) return;
    $('sheetSave').disabled = true;
    try {
      await handler();
      closeSheet();
      await render();
      toast('Saved');
    } catch (err) {
      $('sheetSave').disabled = false;
      toast(err.message || 'Could not save.');
    }
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && state.sheet) closeSheet(); });

  // settings: goals persist as you type
  const saveGoal = async (key, el, fallback) => {
    const n = parseInt(el.value, 10);
    state.settings = await store.saveSettings({ [key]: Number.isFinite(n) && n >= 0 ? n : fallback });
  };
  $('goalCal').addEventListener('change', () => saveGoal('calorieGoal', $('goalCal'), 2200));
  $('goalPro').addEventListener('change', () => saveGoal('proteinGoal', $('goalPro'), 160));
  $('apiKey').addEventListener('change', async () => {
    state.settings = await store.saveSettings({ apiKey: $('apiKey').value.trim() });
    toast($('apiKey').value.trim() ? 'API key saved on this device' : 'API key cleared');
  });
  $('effort').addEventListener('change', async () => {
    state.settings = await store.saveSettings({ effort: $('effort').value });
  });

  // settings: CSV
  $('btnExport').addEventListener('click', () => exportCSV().catch(err => toast(err.message)));
  $('btnImport').addEventListener('click', () => $('csvInput').click());
  $('csvInput').addEventListener('change', async e => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      await importCSVText(await file.text(), 'Imported');
    } catch (err) { toast(err.message); }
  });

  $('btnLinkFile').addEventListener('click', async () => {
    try {
      const handle = await files.linkFile(csv.filename());
      // An existing file gets read in first, so linking never silently drops history.
      const text = await files.readLinked(handle).catch(() => '');
      if (text.trim()) await importCSVText(text, `Read ${handle.name}`);
      await files.writeLinked(handle, csv.serialize(await store.allEntries()));
      await renderSettings();
      toast(`Linked ${handle.name}`);
    } catch (err) {
      if (err?.name !== 'AbortError') toast(err.message);
    }
  });
  $('btnSaveFile').addEventListener('click', () => saveToLinkedFile().catch(err => toast(err.message)));

  $('btnWipe').addEventListener('click', async () => {
    if (!confirm('Delete every logged item, photo and setting on this device? Export a CSV first if you want a copy.')) return;
    await store.wipe();
    state.settings = await store.getSettings();
    await render();
    toast('All data deleted');
  });
}

/* ============================ boot ============================ */

async function boot() {
  state.settings = await store.getSettings();
  store.requestPersistence();
  wire();
  await render();

  // Re-check the date when the app comes back to the foreground, so leaving it open
  // overnight doesn't leave you logging into yesterday.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || state.sheet) return;
    const today = store.localDate();
    if (state.date !== today && state.view === 'today') { state.date = today; renderToday(); }
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* offline support is optional */ });
  }
}

boot();
