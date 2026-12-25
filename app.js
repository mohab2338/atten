const fb = firebase.initializeApp({ apiKey: 'AIzaSyCo3aa8gG5qZ3m_ayWqKZU1vgg9uNXK-zM', authDomain: 'attendance-2a8f8.firebaseapp.com', projectId: 'attendance-2a8f8', appId: '1:567129329932:web:7f64d6a2033a8f97763929' });
const auth = fb.auth(), store = fb.firestore();
const LIVE = '2026-12-25';
const TODAY = new Date().toLocaleDateString('en-CA');
let users = [], db, me, view = '', who, [from, to] = cycleOf(TODAY);
const rowsOf = async q => (await q.get()).docs.map(d => ({ ...d.data(), key: d.id }));
async function load() {
  const uid = auth.currentUser.uid, U = store.collection('users');
  me = { ...(await U.doc(uid).get()).data(), id: uid };
  const admin = me.role === 'admin';
  const others = admin ? await rowsOf(U) : me.role === 'manager' ? await rowsOf(U.where('managerUid', '==', uid)) : [];
  users = [me, ...others.filter(u => u.key !== uid).map(u => ({ ...u, id: u.key }))].map(u => ({ ...u, name: u.fullName, manager: u.managerUid }));
  const mine = async c => admin ? rowsOf(store.collection(c))
    : (await Promise.all(users.map(u => rowsOf(store.collection(c).where('uid', '==', u.id))))).flat();
  const punches = (await mine('punches')).map(p => ({ ...p, id: p.uid }));
  const entries = (await mine('entries')).map(e => ({ ...e, id: e.uid, at: e.createdAt?.toMillis() || Date.now() }));
  let evs = [];
  if (admin) evs = await rowsOf(store.collection('evaluations'));
  else for (const f of me.role === 'manager' ? ['uid', 'managerUid'] : ['uid']) evs.push(...await rowsOf(store.collection('evaluations').where(f, '==', uid)));
  db = { punches, entries, holidays: (await rowsOf(store.collection('holidays'))).map(h => h.key),
    evals: Object.fromEntries(evs.map(e => [e.key, { ...e, at: e.startedAt, decisions: e.decisions || {} }])) };
  who = who || staff()[0]?.id;
  render();
}
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const hm = m => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
const clock = m => m === undefined ? '—' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const weekday = d => new Date(d).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
const person = id => users.find(u => u.id === id);
const team = () => users.filter(u => u.manager === me.id);
const staff = () => users.filter(u => u.role !== 'admin' && (u.role === 'employee' || u.employeeId));
const evalKey = (id, date) => id + '_' + cycleOf(date)[0];
function report(id, a = from, b = to) {
  return days(a, b).filter(d => d >= LIVE && d < TODAY).map(date => {
    const ev = db.evals[evalKey(id, date)];
    return calcDay(date,
      db.punches.filter(p => p.id === id && p.date === date).map(p => toMin(p.time)),
      db.entries.filter(e => e.id === id && e.date === date && (!ev || e.at <= ev.at)),
      db.holidays, ev?.status === 'submitted' ? ev.decisions[date] : undefined);
  });
}
const total = (rows, k) => rows.reduce((s, r) => s + r[k], 0);
const summary = rows => `<div class="card">Delay <b>${hm(total(rows, 'delay'))}</b> · Missed days <b>${total(rows, 'missed')}</b> · Excused <b>${hm(total(rows, 'excused'))}</b> · Overtime <b>${hm(total(rows, 'overtime'))}</b></div>`;
const table = (head, body) => `<div class="card"><table><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr>${body.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</table></div>`;
const cells = r => ({ Date: r.date, Day: weekday(r.date), In: clock(r.in), Out: clock(r.out), Notes: r.notes,
  Delay: hm(r.delay), 'Missed day': r.missed, Excused: hm(r.excused), Overtime: hm(r.overtime),
  Status: r.off ? 'Day off' : r.incomplete ? 'Incomplete' : '' });
const dayTable = (id, rows) => table(Object.keys(cells(rows[0] || { date: from, delay: 0, excused: 0, overtime: 0 })).concat('Decision'),
  rows.map(r => Object.values(cells(r)).map(esc).concat(esc(db.evals[evalKey(id, r.date)]?.decisions[r.date] || ''))));
const range = () => `<div class="row">From <input type="date" id="from" value="${from}"> to <input type="date" id="to" value="${to}"></div>`;
const views = {
  'Add time': () => `<div class="card row"><select id="type"><option value="situation">Situation</option><option value="overtime">Overtime</option></select>
    <input type="date" id="date" value="${TODAY}"><input type="time" id="a" value="09:00"><input type="time" id="b" value="10:00">
    <input id="note" placeholder="What happened and why?" size="34"><button data-do="add">Save</button></div>`,
  'My time': () => range() + summary(report(me.id)) + dayTable(me.id, report(me.id)),
  'My team': () => range() + table(['Employee', 'Delay', 'Missed days', 'Excused', 'Overtime'], team().map(u => {
      const r = report(u.id);
      return [esc(u.name), hm(total(r, 'delay')), total(r, 'missed'), hm(total(r, 'excused')), hm(total(r, 'overtime'))];
    })) + table(['Employee', 'Date', 'Day', 'From', 'To', 'Note'], db.entries.filter(e => e.type === 'overtime' && e.date >= from && e.date <= to && person(e.id)?.manager === me.id)
      .map(e => [person(e.id).name, e.date, weekday(e.date), e.from, e.to, e.note].map(esc))),
  Evaluation: () => Object.entries(db.evals).filter(([k, v]) => v.status === 'open' && person(k.split('_')[0])?.manager === me.id).map(([k, v]) => {
      const [id, start] = k.split('_');
      const lines = report(id, ...cycleOf(start)).filter(r => r.review);
      return `<h3>${esc(person(id).name)}, cycle from ${start}</h3>` + table(['Date', 'Day', 'In', 'Out', 'Missing', 'Excuse', 'Decision'], lines.map(r =>
        [r.date, weekday(r.date), clock(r.in), clock(r.out), r.missed ? 'Missed day' : r.incomplete ? 'One punch only' : hm(r.delay + r.excused), esc(r.notes),
          `<select data-k="${esc(k)}" data-d="${r.date}"><option value="">Choose</option><option value="approve">Approve</option><option value="reject">Reject</option></select>`]))
        + `<button data-do="submit" data-k="${esc(k)}">Submit</button>`;
    }).join('') || '<div class="card">Nothing to evaluate.</div>',
  Reports: () => `<div class="row"><select id="who">${staff().map(u => `<option value="${esc(u.id)}" ${u.id === who ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></div>` + range()
    + `<div class="row"><button data-do="start">Manager evaluation</button><button data-do="export" class="alt">Export Excel</button><button data-do="reopen" class="alt">Reopen evaluation</button>
       <span>Status: ${esc(db.evals[evalKey(who, from)]?.status || 'not started')}</span></div>` + summary(report(who)) + dayTable(who, report(who)),
  'Import and holidays': () => `<div class="card row"><input type="file" id="file" accept=".xlsx"><button data-do="template" class="alt">Download template</button></div>
    <div class="card row"><input type="date" id="hol"><button data-do="holiday">Add holiday</button> ${db.holidays.map(esc).join(', ')}</div>`
};
function render() {
  const own = me.role === 'employee' || (me.role === 'manager' && me.employeeId);
  const tabs = me.role === 'admin' ? ['Reports', 'Import and holidays']
    : [...(own ? ['Add time', 'My time'] : []), ...(me.role === 'manager' ? ['My team', 'Evaluation'] : [])];
  if (!tabs.includes(view)) view = tabs[0];
  const pending = Object.entries(db.evals).filter(([k, v]) => v.status === 'open' && person(k.split('_')[0])?.manager === me.id).length;
  $('#bar').innerHTML = `<b>${esc(me.name)}</b><button data-do="logout" class="alt">Sign out</button>`
    + tabs.map(t => `<button data-tab="${t}" class="${t === view ? '' : 'alt'}">${t}${t === 'Evaluation' && pending ? ` (${pending} new)` : ''}</button>`).join('');
  $('#app').innerHTML = views[view]();
}
const actions = {
  logout: () => auth.signOut().then(() => location.reload()),
  async add() {
    const [type, date, a, b, note] = ['#type', '#date', '#a', '#b', '#note'].map(s => $(s).value);
    if (!date || !(a < b)) return alert('Choose a date, and an end time after the start.');
    await store.collection('entries').add({ uid: me.id, type, date, from: a, to: b, note, createdAt: firebase.firestore.FieldValue.serverTimestamp() });
    alert('Saved.');
  },
  async start() {
    const [a, b] = cycleOf(from);
    if (b >= TODAY) return alert('This cycle has not ended yet.');
    for (const u of staff().filter(u => u.manager && !db.evals[evalKey(u.id, a)]))
      await store.collection('evaluations').doc(evalKey(u.id, a)).set({ uid: u.id, managerUid: u.manager, status: 'open', startedAt: Date.now(), decisions: {} });
  },
  async reopen() { if (db.evals[evalKey(who, from)]) await store.collection('evaluations').doc(evalKey(who, from)).update({ status: 'open' }); },
  async submit(el) {
    const picks = [...document.querySelectorAll('select[data-d]')].filter(s => s.dataset.k === el.dataset.k);
    if (picks.some(s => !s.value)) return alert('Choose approve or reject on every line.');
    await store.collection('evaluations').doc(el.dataset.k).update({ status: 'submitted', submittedAt: Date.now(),
      decisions: Object.fromEntries(picks.map(s => [s.dataset.d, s.value])) });
  },
  async holiday() { if ($('#hol').value) await store.collection('holidays').doc($('#hol').value).set({}); },
  export() {
    const wb = XLSX.utils.book_new();
    staff().forEach(u => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(report(u.id).map(r =>
      ({ Employee: u.name, ...cells(r), Decision: db.evals[evalKey(u.id, r.date)]?.decisions[r.date] || '' }))), u.name.slice(0, 31)));
    XLSX.writeFile(wb, `attendance_${from}_${to}.xlsx`);
  },
  template() {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['employee_id', 'full_name', 'site', 'date', 'time'], ['101', 'Employee name', 'A', '2026-12-27', '09:00']]), 'punches');
    XLSX.writeFile(wb, 'import_template.xlsx');
  }
};
async function importFile(file) {
  const wb = XLSX.read(await file.arrayBuffer());
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { raw: false, dateNF: 'yyyy-mm-dd' });
  const byId = Object.fromEntries(users.filter(u => u.employeeId).map(u => [u.employeeId, u.id]));
  const good = rows.map(r => ({ employeeId: String(r.employee_id), site: String(r.site), date: String(r.date), time: String(r.time).padStart(5, '0') }))
    .filter(p => byId[p.employeeId] && /^[\w-]+$/.test(p.site) && /^\d{4}-\d\d-\d\d$/.test(p.date) && p.date >= LIVE && /^([01]\d|2[0-3]):[0-5]\d$/.test(p.time));
  if (!confirm(`${rows.length} rows, ${good.length} valid. Import?`)) return;
  for (let i = 0; i < good.length; i += 400) {
    const batch = store.batch();
    good.slice(i, i + 400).forEach(p => batch.set(store.collection('punches').doc([p.employeeId, p.site, p.date, p.time].join('_')), { ...p, uid: byId[p.employeeId] }));
    await batch.commit();
  }
  await load();
}
document.addEventListener('click', async e => {
  const el = e.target.closest('button'); if (!el) return;
  try {
    if (el.id === 'signin') await auth.signInWithEmailAndPassword($('#user').value.trim().toLowerCase() + '@attendance.local', $('#pass').value);
    else if (el.id === 'setpass') {
      await auth.currentUser.updatePassword($('#new').value);
      await store.collection('users').doc(auth.currentUser.uid).update({ mustChangePassword: false });
      await load();
    } else if (el.dataset.tab) { view = el.dataset.tab; render(); }
    else if (el.dataset.do) { await actions[el.dataset.do](el); if (!['logout', 'export', 'template'].includes(el.dataset.do)) await load(); }
  } catch (err) { alert(err.message); }
});
document.addEventListener('change', e => {
  const { id, value, files } = e.target;
  if (id === 'file') return importFile(files[0]);
  if (id === 'me') me = person(value); else if (id === 'who') who = value;
  else if (id === 'from') from = value; else if (id === 'to') to = value; else return;
  render();
});
auth.onAuthStateChanged(async user => {
  if (!user) return $('#app').innerHTML = '<div class="card row"><input id="user" placeholder="Username"><input id="pass" type="password" placeholder="Password"><button id="signin">Sign in</button></div>';
  try {
    const mine = await store.collection('users').doc(user.uid).get();
    if (mine.data().mustChangePassword) $('#app').innerHTML = '<div class="card row"><input id="new" type="password" placeholder="New password"><button id="setpass">Change password</button></div>';
    else await load();
  } catch (err) { alert(err.message); }
});
