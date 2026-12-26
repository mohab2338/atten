const fb = firebase.initializeApp({ apiKey: 'AIzaSyCo3aa8gG5qZ3m_ayWqKZU1vgg9uNXK-zM', authDomain: 'attendance-2a8f8.firebaseapp.com', projectId: 'attendance-2a8f8', appId: '1:567129329932:web:7f64d6a2033a8f97763929' });
const auth = fb.auth(), store = fb.firestore();
const LIVE = '2026-12-25';
const TODAY = new Date().toLocaleDateString('en-CA');
const normalizeUserName = name => String(name ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const GATEWORX_USERS = new Set([
  'Admin', 'Amr', 'shimaa Abbas', 'abdelrahman', 'M@raafat', 'mohamed magdy',
  'Mai', 'Menna', 'Doaa', 'shimaa Elsayed'
].map(normalizeUserName));
const companyLogo = profile => {
  const gateworx = String(profile?.role ?? '').toLowerCase() === 'admin'
    || GATEWORX_USERS.has(normalizeUserName(profile?.fullName));
  return gateworx
    ? { src: 'assets/gateworx-logo.png', name: 'GATEWORX' }
    : { src: 'assets/gatelock-logo.png', name: 'GateLock' };
};
let users = [], db, me, view = '', who, openSummary = '', [from, to] = cycleOf(TODAY);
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
const pageHeading = (title, description) => `<div class="page-heading"><div><h1>${title}</h1><p>${description}</p></div></div>`;
const summaryDetails = (kind, rows, id) => {
  const matching = rows.filter(r => kind === 'delay' ? r.delay > 0
    : kind === 'missed' ? r.missed > 0
    : kind === 'excused' ? r.excused > 0
    : r.overtime > 0);
  const dayEntries = (date, type) => {
    const evaluation = db.evals[evalKey(id, date)];
    return db.entries.filter(e => e.id === id && e.date === date && e.type === type
      && (!evaluation || e.at <= evaluation.at));
  };
  let head, body;
  if (kind === 'delay') {
    head = ['Date', 'First punch', 'Last punch', 'Delay'];
    body = matching.map(r => [esc(r.date), esc(clock(r.in)), esc(clock(r.out)), `<span class="badge tone-delay">${hm(r.delay)}</span>`]);
  } else if (kind === 'missed') {
    head = ['Date', 'First punch', 'Last punch', 'Attendance'];
    body = matching.map(r => [esc(r.date), esc(clock(r.in)), esc(clock(r.out)),
      `<span class="badge tone-missed">${r.in === undefined ? 'No punches recorded' : 'Missed day'}</span>`]);
  } else if (kind === 'excused') {
    head = ['Date', 'Situation entries', 'Excused time'];
    body = matching.map(r => {
      const entries = dayEntries(r.date, 'situation');
      const times = entries.length
        ? entries.map(e => `<span class="summary-time-entry">${esc(e.from)}–${esc(e.to)}${e.note ? ` · ${esc(e.note)}` : ''}</span>`).join('')
        : '<span class="muted">No situation entry; time was excused by evaluation.</span>';
      return [esc(r.date), times, `<span class="badge tone-excused">${hm(r.excused)}</span>`];
    });
  } else {
    head = ['Date', 'Overtime entries', 'Credited overtime'];
    body = matching.map(r => {
      const entries = dayEntries(r.date, 'overtime');
      const times = entries.length
        ? entries.map(e => `<span class="summary-time-entry">${esc(e.from)}–${esc(e.to)}${e.note ? ` · ${esc(e.note)}` : ''}</span>`).join('')
        : '<span class="muted">No overtime entry found.</span>';
      return [esc(r.date), times, `<span class="badge tone-overtime">${hm(r.overtime)}</span>`];
    });
  }
  const titles = { delay: 'Delay details', missed: 'Missed-day details', excused: 'Excused-time details', overtime: 'Overtime details' };
  return `<section class="card summary-detail" id="summary-details" aria-live="polite">
    <div class="summary-detail-heading"><h2>${titles[kind]}</h2><button type="button" class="alt small" data-close-summary aria-label="Close details">Close</button></div>
    ${table(head, body)}
  </section>`;
};
const summary = (rows, id) => {
  const cards = [
    ['delay', 'Delay', hm(total(rows, 'delay')), 'tone-delay'],
    ['missed', 'Missed days', String(total(rows, 'missed')), 'tone-missed'],
    ['excused', 'Excused time', hm(total(rows, 'excused')), 'tone-excused'],
    ['overtime', 'Overtime', hm(total(rows, 'overtime')), 'tone-overtime']
  ];
  return `<div class="stats">${cards.map(([kind, label, value, tone]) =>
    `<button type="button" class="stat ${tone}" data-summary="${kind}" aria-expanded="${openSummary === kind}" aria-controls="summary-details">
      <span class="stat-label">${label}</span><strong class="stat-value">${value}</strong><span class="stat-hint">${openSummary === kind ? 'Showing details' : 'View details'} <span aria-hidden="true">↗</span></span>
    </button>`).join('')}
  </div>${openSummary ? summaryDetails(openSummary, rows, id) : ''}`;
};
const table = (head, body) => `<div class="card table-card"><div class="table-scroll"><table>
  <thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead>
  <tbody>${body.length ? body.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')
    : `<tr><td class="empty-state" colspan="${head.length}">No records to show for this selection.</td></tr>`}</tbody>
</table></div></div>`;
const cells = r => ({ Date: r.date, Day: weekday(r.date), In: clock(r.in), Out: clock(r.out), Notes: r.notes,
  Delay: hm(r.delay), 'Missed day': r.missed, Excused: hm(r.excused), Overtime: hm(r.overtime),
  Status: r.off ? 'Day off' : r.incomplete ? 'Incomplete' : '' });
const dayTable = (id, rows) => table(Object.keys(cells(rows[0] || { date: from, delay: 0, excused: 0, overtime: 0 })).concat('Decision'),
  rows.map(r => {
    const values = cells(r);
    const decision = db.evals[evalKey(id, r.date)]?.decisions[r.date] || '';
    return Object.entries(values).map(([key, value]) => {
      if (key === 'Notes') {
        const situation = db.entries.some(e => e.id === id && e.date === r.date && e.type === 'situation');
        return `${situation ? '<span class="badge tone-excused">Situation</span> ' : ''}<span class="note-text" title="${esc(value)}">${esc(value || '—')}</span>`;
      }
      if (key === 'Delay' && r.delay > 0) return `<span class="badge tone-delay">${esc(value)}</span>`;
      if (key === 'Missed day' && r.missed > 0) return `<span class="badge tone-missed">Missed</span>`;
      if (key === 'Excused' && r.excused > 0) return `<span class="badge tone-excused">${esc(value)}</span>`;
      if (key === 'Overtime' && r.overtime > 0) return `<span class="badge tone-overtime">${esc(value)}</span>`;
      if (key === 'Status' && value) return `<span class="badge neutral">${esc(value)}</span>`;
      return esc(value || '—');
    }).concat(decision ? `<span class="badge ${decision === 'approve' ? 'approved' : 'rejected'}">${esc(decision)}</span>` : '—');
  }));
const range = () => `<div class="range-row">
  <div class="field"><label for="from">FROM</label><input type="date" id="from" value="${from}"></div>
  <div class="field"><label for="to">TO</label><input type="date" id="to" value="${to}"></div>
</div>`;
const userEntries = (id, a, b) => db.entries
  .filter(e => e.id === id && (!a || e.date >= a) && (!b || e.date <= b))
  .sort((x, y) => y.date.localeCompare(x.date) || y.at - x.at);
const entriesTable = (entries, canDelete = false) => table(
  ['Type', 'Date', 'From', 'To', 'Note', ...(canDelete ? ['Actions'] : [])],
  entries.map(e => [
    `<span class="badge ${e.type === 'situation' ? 'tone-excused' : 'tone-overtime'}">${e.type === 'situation' ? 'Situation' : 'Overtime'}</span>`,
    esc(e.date), esc(e.from), esc(e.to), `<span class="note-text" title="${esc(e.note)}">${esc(e.note || '—')}</span>`,
    ...(canDelete ? [`<button class="danger small" data-do="deleteEntry" data-entry="${esc(e.key)}" aria-label="Delete ${esc(e.type)} for ${esc(e.date)}">Delete</button>`] : [])
  ])
);
const views = {
  'Add time': () => pageHeading('Add a time entry', 'Record a situation or overtime period for a specific day.')
    + `<div class="card form-card">
      <div class="field"><label for="type">ENTRY TYPE</label><select id="type"><option value="situation">Situation</option><option value="overtime">Overtime</option></select></div>
      <div class="field"><label for="date">DATE</label><input type="date" id="date" value="${TODAY}"></div>
      <div class="field"><label for="a">FROM</label><input type="time" id="a" value="09:00"></div>
      <div class="field"><label for="b">TO</label><input type="time" id="b" value="10:00"></div>
      <div class="field grow"><label for="note">NOTE</label><input id="note" placeholder="What happened and why?"></div>
      <button data-do="add">Save entry</button></div>
      <p class="notice">Situations are included in attendance calculations. Overtime is counted only when supported by recorded punches.</p>
      <h2 class="section-heading">Recent entries</h2>${entriesTable(userEntries(me.id).slice(0, 10), true)}`,
  'My time': () => pageHeading('My attendance', 'Your daily punches and attendance totals for the selected period.')
    + range() + summary(report(me.id), me.id) + `<h2 class="section-heading">Daily attendance</h2>` + dayTable(me.id, report(me.id))
    + `<h2 class="section-heading">Situations and overtime entered</h2>` + entriesTable(userEntries(me.id, from, to), true),
  'My team': () => pageHeading('My team', 'A summary of attendance and overtime for your team.')
    + range() + `<h2 class="section-heading">Team attendance</h2>` + table(['Employee', 'Delay', 'Missed days', 'Excused', 'Overtime'], team().map(u => {
      const r = report(u.id);
      return [esc(u.name), `<span class="badge tone-delay">${hm(total(r, 'delay'))}</span>`, `<span class="badge tone-missed">${total(r, 'missed')}</span>`,
        `<span class="badge tone-excused">${hm(total(r, 'excused'))}</span>`, `<span class="badge tone-overtime">${hm(total(r, 'overtime'))}</span>`];
    })) + `<h2 class="section-heading">Overtime entries</h2>` + table(['Employee', 'Date', 'Day', 'From', 'To', 'Note'], db.entries.filter(e => e.type === 'overtime' && e.date >= from && e.date <= to && person(e.id)?.manager === me.id)
      .map(e => [esc(person(e.id).name), esc(e.date), esc(weekday(e.date)), esc(e.from), esc(e.to), `<span class="note-text" title="${esc(e.note)}">${esc(e.note || '—')}</span>`])),
  Evaluation: () => pageHeading('Attendance evaluation', 'Review and decide on each flagged attendance line for your team.')
    + (Object.entries(db.evals).filter(([k, v]) => v.status === 'open' && person(k.split('_')[0])?.manager === me.id).map(([k, v]) => {
      const [id, start] = k.split('_');
      const lines = report(id, ...cycleOf(start)).filter(r => r.review);
      return `<h3>${esc(person(id).name)}, cycle from ${start}</h3>` + table(['Date', 'Day', 'In', 'Out', 'Missing', 'Excuse', 'Decision'], lines.map(r =>
        [esc(r.date), esc(weekday(r.date)), esc(clock(r.in)), esc(clock(r.out)),
          r.missed ? '<span class="badge tone-missed">Missed day</span>' : r.incomplete ? '<span class="badge neutral">One punch only</span>' : `<span class="badge tone-delay">${hm(r.delay + r.excused)}</span>`,
          `${db.entries.some(e => e.id === id && e.date === r.date && e.type === 'situation') ? '<span class="badge tone-excused">Situation</span> ' : ''}<span class="note-text" title="${esc(r.notes)}">${esc(r.notes || '—')}</span>`,
          `<select aria-label="Decision for ${esc(r.date)}" data-k="${esc(k)}" data-d="${r.date}"><option value="">Choose</option><option value="approve">Approve</option><option value="reject">Reject</option></select>`]))
        + `<div class="toolbar"><button data-do="submit" data-k="${esc(k)}">Submit evaluation</button></div>`;
    }).join('') || '<div class="card empty-state">There are no attendance evaluations waiting for you.</div>'),
  Reports: () => pageHeading('Attendance report', 'Review, filter and export your employee attendance.')
    + `<div class="toolbar filterbar card">
       <div class="field employee-filter"><label for="who">EMPLOYEE</label><select id="who">${staff().map(u => `<option value="${esc(u.id)}" ${u.id === who ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></div>
       <div class="field date-filter"><label for="from">FROM</label><input type="date" id="from" value="${from}"></div>
       <div class="field date-filter"><label for="to">TO</label><input type="date" id="to" value="${to}"></div>
       <div class="filter-actions"><button data-do="start">Manager evaluation</button><button data-do="export" class="alt">Export Excel</button><button data-do="reopen" class="alt">Reopen evaluation</button></div>
       <span class="badge neutral">Evaluation: ${esc(db.evals[evalKey(who, from)]?.status || 'not started')}</span></div>`
    + summary(report(who), who) + `<div class="report-section-heading"><h2 class="section-heading">Attendance details</h2><span class="report-period">${esc(from)} – ${esc(to)}</span></div>` + dayTable(who, report(who)),
  'Import and holidays': () => pageHeading('Data and holidays', 'Import fingerprint attendance records and maintain company holidays.')
    + `<h2 class="section-heading">Import punch records</h2><div class="card toolbar"><div class="field grow"><label for="file">EXCEL WORKBOOK (.XLSX)</label><input type="file" id="file" accept=".xlsx"></div><button data-do="template" class="alt">Download template</button></div>
    <h2 class="section-heading">Company holidays</h2><div class="card toolbar"><div class="field"><label for="hol">HOLIDAY DATE</label><input type="date" id="hol"></div><button data-do="holiday">Add holiday</button></div>
    <div class="card toolbar"><span class="muted">Added dates</span><strong>${db.holidays.length ? db.holidays.map(esc).join(', ') : 'No holidays added yet.'}</strong></div>`
};
function render() {
  const own = me.role === 'employee' || (me.role === 'manager' && me.employeeId);
  const tabs = me.role === 'admin' ? ['Reports', 'Import and holidays']
    : [...(own ? ['Add time', 'My time'] : []), ...(me.role === 'manager' ? ['My team', 'Evaluation'] : [])];
  if (!tabs.includes(view)) view = tabs[0];
  const pending = Object.entries(db.evals).filter(([k, v]) => v.status === 'open' && person(k.split('_')[0])?.manager === me.id).length;
  const logo = companyLogo(me);
  $('#bar').classList.toggle('gatelock-theme', logo.name === 'GateLock');
  $('#bar').innerHTML = `<div class="brand-lockup" aria-label="${logo.name} Attendance">
      <img src="${logo.src}" alt="${logo.name}">
      <span class="brand-copy"><strong>Attendance</strong><small>TIME &amp; REPORTING</small></span>
    </div>
    <nav class="top-nav" aria-label="Main navigation">${tabs.map(t => `<button data-tab="${t}" class="${t === view ? 'active' : ''}">${t}${t === 'Evaluation' && pending ? ` <span class="nav-count">${pending}</span>` : ''}</button>`).join('')}</nav>
    <div class="bar-account"><span class="account-name">${esc(me.name)}</span><button data-do="logout" class="alt">Sign out</button></div>`;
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
  async deleteEntry(el) {
    const entry = db.entries.find(e => e.key === el.dataset.entry);
    if (!entry || entry.uid !== me.id) throw new Error('This entry is no longer available or you do not have permission to delete it.');
    if (!confirm(`Delete this ${entry.type} entry for ${entry.date}? This cannot be undone.`)) return;
    await store.collection('entries').doc(entry.key).delete();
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
const loginMarkup = () => `<section class="card auth-card">
  <div class="auth-brand" role="img" aria-label="GATEWORX and GateLock logos alternate">
    <img class="auth-logo-first" src="assets/gateworx-logo.png" alt="" aria-hidden="true">
    <img class="auth-logo-second" src="assets/gatelock-logo.png" alt="" aria-hidden="true">
  </div>
  <h1>Welcome back</h1><p>Sign in to view your attendance workspace.</p>
  <div class="field"><label for="user">USERNAME</label><input id="user" placeholder="Username" autocomplete="username"></div>
  <div class="field"><label for="pass">PASSWORD</label><input id="pass" type="password" placeholder="Password" autocomplete="current-password"></div>
  <button id="signin">Sign in</button>
</section>`;
const passwordMarkup = profile => {
  const logo = companyLogo(profile);
  return `<section class="card auth-card">
    <div class="auth-brand"><img src="${logo.src}" alt="${logo.name} logo"></div>
    <h1>Set a new password</h1><p>Update your temporary password to continue.</p>
    <div class="field"><label for="new">NEW PASSWORD</label><input id="new" type="password" placeholder="New password" autocomplete="new-password"></div>
    <button id="setpass">Change password</button>
  </section>`;
};
document.addEventListener('click', async e => {
  const el = e.target.closest('button'); if (!el) return;
  try {
    if (el.id === 'signin') await auth.signInWithEmailAndPassword($('#user').value.trim().toLowerCase() + '@attendance.local', $('#pass').value);
    else if (el.id === 'setpass') {
      await auth.currentUser.updatePassword($('#new').value);
      await store.collection('users').doc(auth.currentUser.uid).update({ mustChangePassword: false });
      await load();
    } else if (el.dataset.summary) {
      openSummary = openSummary === el.dataset.summary ? '' : el.dataset.summary;
      render();
    } else if (el.hasAttribute('data-close-summary')) {
      openSummary = '';
      render();
    } else if (el.dataset.tab) { view = el.dataset.tab; openSummary = ''; render(); }
    else if (el.dataset.do) { await actions[el.dataset.do](el); if (!['logout', 'export', 'template'].includes(el.dataset.do)) await load(); }
  } catch (err) { alert(err.message); }
});
document.addEventListener('change', e => {
  const { id, value, files } = e.target;
  if (id === 'file') return importFile(files[0]);
  if (id === 'me') me = person(value); else if (id === 'who') who = value;
  else if (id === 'from') from = value; else if (id === 'to') to = value; else return;
  openSummary = '';
  render();
});
auth.onAuthStateChanged(async user => {
  if (!user) {
    $('#app').innerHTML = loginMarkup();
    return;
  }
  try {
    const mine = await store.collection('users').doc(user.uid).get();
    if (mine.data().mustChangePassword) $('#app').innerHTML = passwordMarkup(mine.data());
    else await load();
  } catch (err) { alert(err.message); }
});
