const fb = firebase.initializeApp({ apiKey: 'AIzaSyCo3aa8gG5qZ3m_ayWqKZU1vgg9uNXK-zM', authDomain: 'attendance-2a8f8.firebaseapp.com', projectId: 'attendance-2a8f8', appId: '1:567129329932:web:7f64d6a2033a8f97763929' });
const auth = fb.auth(), store = fb.firestore();
const TODAY = new Date().toLocaleDateString('en-CA');
const RETENTION_START = shiftMonths(TODAY, -4);
const normalizeUserName = name => String(name ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const GATEWORX_USERS = new Set([
  'Admin', 'Amr', 'shimaa Abbas', 'abdelrahman', 'M@raafat', 'mohamed magdy',
  'Mai', 'Menna', 'Doaa', 'shimaa Elsayed'
].map(normalizeUserName));
const companyLogo = profile => {
  const storedBrand = String(profile?.brand ?? '').trim().toLowerCase();
  const legacyGateworx = String(profile?.role ?? '').toLowerCase() === 'admin'
    || GATEWORX_USERS.has(normalizeUserName(profile?.fullName));
  const brand = storedBrand === 'gateworx' || storedBrand === 'gatelock'
    ? storedBrand : legacyGateworx ? 'gateworx' : 'gatelock';
  return brand === 'gateworx'
    ? { brand, src: 'assets/gateworx-logo.png', name: 'GATEWORX' }
    : { brand, src: 'assets/gatelock-logo.png', name: 'GateLock' };
};
let users = [], db, me, view = '', who, openSummary = '', showDeductions = false, [from, to] = cycleOf(TODAY);
let selectionMode = false, selectedDays = new Set(), managerWho = '', mailSettings = { sender: '', passwordConfigured: false, employees: {} };
let emailMessage = '', emailFrom = RETENTION_START, emailTo = TODAY, longPressTimer;
let evaluationTimer;
let deviceSettings = { devices: [], credentialConfigured: false, credentialFileName: '' };
let discoveredDeviceUsers = [], deviceMessage = '', selectedDeviceId = '', editingDeviceId = '', pendingProvision = null;
let devicePeriod = '7', deviceStart = '', deviceEnd = '';
let geofenceBusy = false, geofenceMessage = null;
const rowsOf = async q => (await q.get()).docs.map(d => ({ ...d.data(), key: d.id }));
const timestampDate = value => typeof value?.toDate === 'function'
  ? value.toDate()
  : value ? new Date(value) : null;
function evaluationDeadline(evaluation) {
  const explicit = timestampDate(evaluation.closeAt);
  if (explicit) return explicit;
  const started = timestampDate(evaluation.startedAt);
  if (!started) return null;
  started.setHours(17, 0, 0, 0);
  return started;
}
const evaluationIsOpen = evaluation => evaluation?.status === 'open'
  && (!evaluationDeadline(evaluation) || evaluationDeadline(evaluation).getTime() > Date.now());
const decisionsFor = (evaluation, date) => {
  const decision = evaluation?.decisions?.[date];
  return typeof decision === 'string'
    ? { attendance: decision, overtime: '' }
    : { attendance: decision?.attendance || '', overtime: decision?.overtime || '' };
};
function endOfTodayAtFive() {
  const closeAt = new Date();
  closeAt.setHours(17, 0, 0, 0);
  return closeAt;
}
function nextEvaluationDeadline() {
  const deadline = endOfTodayAtFive();
  if (deadline.getTime() <= Date.now()) deadline.setDate(deadline.getDate() + 1);
  return deadline;
}
function scheduleEvaluationRefresh() {
  clearTimeout(evaluationTimer);
  const nextDeadline = Object.values(db.evals).filter(evaluation => evaluation.status === 'open')
    .map(evaluationDeadline).filter(date => date && date.getTime() > Date.now())
    .sort((a, b) => a - b)[0];
  if (!nextDeadline) return;
  evaluationTimer = setTimeout(() => load().catch(error => notify(error.message, 'error')),
    Math.min(nextDeadline.getTime() - Date.now() + 100, 2147483000));
}
async function closeExpiredEvaluations(evaluations) {
  const expired = evaluations.filter(evaluation => evaluation.status === 'open' && timestampDate(evaluation.closeAt)
    && evaluationDeadline(evaluation)?.getTime() <= Date.now());
  for (let index = 0; index < expired.length; index += 400) {
    const batch = store.batch();
    expired.slice(index, index + 400).forEach(evaluation => batch.update(
      store.collection('evaluations').doc(evaluation.key),
      { status: 'closed', closedAt: firebase.firestore.Timestamp.now() }
    ));
    await batch.commit();
  }
  expired.forEach(evaluation => { evaluation.status = 'closed'; });
}
async function addLegacyEvaluationDeadlines(evaluations, admin) {
  if (!admin) return;
  const legacy = evaluations.filter(evaluation => evaluation.status === 'open' && !evaluation.closeAt && evaluation.startedAt);
  for (let index = 0; index < legacy.length; index += 400) {
    const batch = store.batch();
    legacy.slice(index, index + 400).forEach(evaluation => {
      const closeAt = new Date(evaluation.startedAt);
      closeAt.setHours(17, 0, 0, 0);
      evaluation.closeAt = firebase.firestore.Timestamp.fromDate(closeAt);
      batch.update(store.collection('evaluations').doc(evaluation.key), { closeAt: evaluation.closeAt });
    });
    await batch.commit();
  }
}
const punchExpired = punch => punch.date < RETENTION_START
  || (typeof punch.expiresAt?.toMillis === 'function' && punch.expiresAt.toMillis() <= Date.now());
function uniquePunches(punches) {
  const groups = new Map();
  punches.filter(punch => !punchExpired(punch)).forEach(punch => {
    const key = `${punch.uid}_${punch.date}_${punch.time}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(punch);
  });
  return [...groups].map(([key, matches]) => matches.find(punch => punch.key === key) || matches[0]);
}
async function cleanPunches(punches) {
  const unique = uniquePunches(punches);
  const keep = new Set(unique.map(punch => punch.key));
  const obsolete = punches.filter(punch => !keep.has(punch.key));
  for (let index = 0; index < obsolete.length; index += 400) {
    const batch = store.batch();
    obsolete.slice(index, index + 400).forEach(punch => batch.delete(store.collection('punches').doc(punch.key)));
    await batch.commit();
  }
  return unique;
}
async function load() {
  const uid = auth.currentUser.uid, U = store.collection('users');
  me = { ...(await U.doc(uid).get()).data(), id: uid };
  const admin = me.role === 'admin';
  const others = admin ? await rowsOf(U) : me.role === 'manager' ? await rowsOf(U.where('managerUid', '==', uid)) : [];
  users = [me, ...others.filter(u => u.key !== uid).map(u => ({ ...u, id: u.key }))].map(u => ({ ...u, name: u.fullName, manager: u.managerUid }));
  const mine = async c => admin ? rowsOf(store.collection(c))
    : (await Promise.all(users.map(u => rowsOf(store.collection(c).where('uid', '==', u.id))))).flat();
  const punchDocs = await mine('punches');
  const punches = (admin ? await cleanPunches(punchDocs) : uniquePunches(punchDocs))
    .map(p => ({ ...p, id: p.uid }));
  const entries = (await mine('entries')).map(e => ({ ...e, id: e.uid, at: e.createdAt?.toMillis() || Date.now() }));
  const adjustments = await mine('attendanceAdjustments');
  const workFromHomeAllowances = admin
    ? await rowsOf(store.collection('workFromHomeAllowances'))
    : (await Promise.all(users.map(async employee => {
      const allowance = await store.collection('workFromHomeAllowances').doc(employee.id).get();
      return allowance.exists ? { ...allowance.data(), key: allowance.id } : null;
    }))).filter(Boolean);
  let evs = [];
  if (admin) evs = await rowsOf(store.collection('evaluations'));
  else for (const f of me.role === 'manager' ? ['uid', 'managerUid'] : ['uid']) evs.push(...await rowsOf(store.collection('evaluations').where(f, '==', uid)));
  const uniqueEvaluations = [...new Map(evs.map(evaluation => [evaluation.key, evaluation])).values()];
  await addLegacyEvaluationDeadlines(uniqueEvaluations, admin);
  if (admin || me.role === 'manager') {
    await closeExpiredEvaluations(uniqueEvaluations.filter(evaluation =>
      admin || evaluation.managerUid === uid));
  }
  db = { punches, entries, adjustments, workFromHomeAllowances,
    holidays: (await rowsOf(store.collection('holidays'))).map(h => h.key),
    evals: Object.fromEntries(uniqueEvaluations.map(e => [e.key, { ...e, at: e.startedAt, decisions: e.decisions || {} }])) };
  if (admin) await synchronizeWorkFromHomeUsage();
  scheduleEvaluationRefresh();
  if (window.desktopAPI && admin) deviceSettings = await window.desktopAPI.getDeviceSettings();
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
const geofencePunchPanel = () => {
  if (window.desktopAPI) return '';
  const now = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(new Date());
  const type = AttendanceGeofence.punchType(now);
  const status = geofenceMessage
    ? `<p class="geofence-punch-result ${geofenceMessage.error ? 'error' : ''}" role="${geofenceMessage.error ? 'alert' : 'status'}">${esc(geofenceMessage.text)}</p>`
    : '';
  return `<section class="card geofence-punch-card">
    <div class="geofence-punch-copy"><strong>Location punch · ${type === 'in' ? 'Punch in' : 'Punch out'}</strong>
      <span>We’ll detect the nearest site automatically. Punching is available within ${AttendanceGeofence.allowedRadiusMeters} m of Technical or Louran; GPS accuracy must be ${AttendanceGeofence.maxAccuracyMeters} m or better. Punch time uses your device clock converted to Egypt time.</span></div>
    <div class="geofence-punch-actions">
      <button type="button" class="alt" data-do="checkGeofenceLocation" ${geofenceBusy ? 'disabled' : ''}>${geofenceBusy ? 'Checking location…' : 'Check my location'}</button>
      <button type="button" data-do="submitGeofencePunch" ${geofenceBusy ? 'disabled' : ''}>${`Punch ${type}`}</button>
    </div>
    ${status}
  </section>`;
};
const currentTeamMemberId = () => {
  const members = team();
  if (!members.some(employee => employee.id === managerWho)) managerWho = members[0]?.id || '';
  return managerWho;
};
const staff = () => users.filter(u => u.role !== 'admin' && (u.role === 'employee' || u.employeeId));
const evalKey = (id, date) => id + '_' + cycleOf(date)[0];
function reportBase(id, a = from, b = to) {
  const cycleStart = cycleOf(a)[0];
  const calculationStart = cycleStart < RETENTION_START ? RETENTION_START : cycleStart;
  const excludedDates = new Set(db.adjustments
    .filter(item => item.uid === id && item.excludePenalty).map(item => item.date));
  const allRows = days(calculationStart, b).filter(d => d >= RETENTION_START && d <= TODAY).map(date => {
    const ev = db.evals[evalKey(id, date)];
    const decisions = decisionsFor(ev, date);
    const punches = db.punches.filter(p => p.id === id && p.date === date);
    const entries = db.entries.filter(e => e.id === id && e.date === date && (!ev || e.at <= ev.at));
    const result = calcDay(date, punches.map(p => toMin(p.time)), entries, db.holidays,
      ev?.status === 'submitted' ? decisions.attendance : undefined,
      ev?.status === 'submitted' ? decisions.overtime : undefined);
    return date === TODAY
      ? { ...result, delay: 0, excused: 0, missed: 0, overtime: 0, overtimeOffset: 0, overtimeAvailable: 0,
        review: false, currentDay: true, decisions }
      : { ...result, decisions, cycleStart, attendanceDecision: decisions.attendance, excludedPenalty: excludedDates.has(date) };
  });
  const policyRows = allRows.map(row => ({ ...row, cycleStart: cycleOf(row.date)[0],
    attendanceDecision: row.attendanceDecision || row.decisions?.attendance,
    excludedPenalty: row.excludedPenalty || excludedDates.has(row.date) }));
  const adjustedRows = applyForgotPunchPolicy(policyRows).map(applyPenaltyExclusion);
  return applyOvertimeOffsets(adjustedRows).filter(row => row.date >= a);
}
function workFromHomeAllowance(id) {
  return db.workFromHomeAllowances.find(item => item.uid === id) || { uid: id, allowedDays: 0, usedDates: [] };
}
function report(id, a = from, b = to) {
  const usedDates = new Set(workFromHomeAllowance(id).usedDates || []);
  return applyWorkFromHomeAllowance(reportBase(id, a, b), usedDates);
}
const workFromHomeSummary = id => {
  const allowance = workFromHomeAllowance(id);
  const usedDates = [...new Set(allowance.usedDates || [])].sort();
  return `<section class="card wfh-summary">
    <div><strong>Work-from-home allowance</strong><span>${usedDates.length} of ${allowance.allowedDays || 0} day${Number(allowance.allowedDays) === 1 ? '' : 's'} used · ${Math.max(0, (allowance.allowedDays || 0) - usedDates.length)} remaining</span></div>
    <p>${usedDates.length ? `Allowance used on: ${usedDates.map(esc).join(', ')}` : 'No missed day has used this allowance yet.'}</p>
  </section>`;
};
async function synchronizeWorkFromHomeUsage() {
  for (const employee of staff()) {
    const current = workFromHomeAllowance(employee.id);
    const allowedDays = Number.isInteger(current.allowedDays) && current.allowedDays > 0
      ? current.allowedDays : 0;
    const eligibleDates = new Set(reportBase(employee.id, RETENTION_START, TODAY)
      .filter(row => row.missed > 0).map(row => row.date));
    const existingDates = [...new Set(current.usedDates || [])]
      .filter(date => date < RETENTION_START || eligibleDates.has(date))
      .sort();
    const usedDates = existingDates.slice(0, allowedDays);
    for (const date of [...eligibleDates].sort()) {
      if (usedDates.length >= allowedDays) break;
      if (!usedDates.includes(date)) usedDates.push(date);
    }
    usedDates.sort();
    if (current.allowedDays === allowedDays
      && JSON.stringify([...(current.usedDates || [])].sort()) === JSON.stringify(usedDates)) continue;
    await store.collection('workFromHomeAllowances').doc(employee.id).set({
      uid: employee.id, allowedDays, usedDates,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
  }
  db.workFromHomeAllowances = await rowsOf(store.collection('workFromHomeAllowances'));
}
const total = (rows, k) => rows.reduce((s, r) => s + r[k], 0);
const pageHeading = (title, description) => `<div class="page-heading"><div><h1>${title}</h1>${description ? `<p>${description}</p>` : ''}</div></div>`;
const summaryDetails = (kind, rows, id) => {
  const matching = rows.filter(r => kind === 'attendance' ? true : kind === 'delay' ? r.delay > 0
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
    head = ['Date', 'Weekday', 'First punch', 'Last punch', 'Delay'];
    body = matching.map(r => [esc(r.date), esc(weekday(r.date)), esc(clock(r.in)), esc(clock(r.out)), `<span class="badge tone-delay">${hm(r.delay)}</span>`]);
  } else if (kind === 'missed') {
    head = ['Date', 'Weekday', 'First punch', 'Last punch', 'Attendance'];
    body = matching.map(r => [esc(r.date), esc(weekday(r.date)), esc(clock(r.in)), esc(clock(r.out)),
      `<span class="badge tone-missed">${r.in === undefined ? 'No punches recorded' : 'Missed day'}</span>`]);
  } else if (kind === 'excused') {
    head = ['Date', 'Weekday', 'Excuse entries', 'Excuse time'];
    body = matching.map(r => {
      const entries = dayEntries(r.date, 'situation');
      const times = entries.length
        ? entries.map(e => `<span class="summary-time-entry">${esc(e.from)}–${esc(e.to)}${e.note ? ` · ${esc(e.note)}` : ''}</span>`).join('')
        : '<span class="muted">No excuse entry; time was excused by manager evaluation.</span>';
      return [esc(r.date), esc(weekday(r.date)), times, `<span class="badge tone-excused">${hm(r.excused)}</span>`];
    });
  } else if (kind === 'overtime') {
    head = ['Date', 'Weekday', 'Overtime entries', 'Overtime used in cycle', 'Cycle overtime offset applied to this day'];
    body = rows.filter(r => r.overtime > 0 || r.overtimeOffset > 0).map(r => {
      const entries = dayEntries(r.date, 'overtime');
      const times = entries.length
        ? entries.map(e => `<span class="summary-time-entry">${esc(e.from)}–${esc(e.to)}${e.note ? ` · ${esc(e.note)}` : ''}</span>`).join('')
        : '<span class="muted">No overtime entry found.</span>';
      return [esc(r.date), esc(weekday(r.date)), times,
        `<span class="badge tone-overtime">${hm(r.overtime)}</span>`,
        `<span class="badge tone-delay">${hm(r.overtimeOffset)}</span>`];
    });
  } else {
    head = ['Date', 'Weekday', 'Expected workday', 'Punch records', 'Status'];
    body = matching.map(r => {
      const count = db.punches.filter(p => p.id === id && p.date === r.date).length;
      return [esc(r.date), esc(weekday(r.date)), r.off ? 'No' : r.currentDay ? 'Current day' : 'Yes',
        count ? `${count} punch${count === 1 ? '' : 'es'}` : 'No record',
        count ? '<span class="badge approved">Recorded</span>' : r.off
          ? '<span class="badge neutral">Day off</span>' : r.currentDay
            ? '<span class="badge neutral">In progress</span>' : '<span class="badge tone-missed">No attendance record</span>'];
    });
  }
  const titles = { delay: 'Delay details', missed: 'Missed-day details', excused: 'Excused-time details',
    overtime: 'Overtime used to offset cycle delays', attendance: 'Expected and recorded attendance days' };
  return `<section class="card summary-detail" id="summary-details" aria-live="polite">
    <div class="summary-detail-heading"><h2>${titles[kind]}</h2><button type="button" class="alt small" data-close-summary aria-label="Close details">Close</button></div>
    ${table(head, body)}
  </section>`;
};
const summary = (rows, id) => {
  const expected = rows.filter(row => !row.off).length;
  const recorded = rows.filter(row => db.punches.some(punch => punch.id === id && punch.date === row.date)).length;
  const cards = [
    ['delay', 'Delay', hm(total(rows, 'delay')), 'tone-delay'],
    ['missed', 'Missed days', String(total(rows, 'missed')), 'tone-missed'],
    ['excused', 'Excused time', hm(total(rows, 'excused')), 'tone-excused'],
    ['overtime', 'Overtime used in cycle', hm(total(rows, 'overtime')), 'tone-overtime'],
    ['attendance', 'Attendance days · recorded / expected', `${recorded} / ${expected}`, 'tone-attendance']
  ];
  return `<div class="stats">${cards.map(([kind, label, value, tone]) =>
    `<button type="button" class="stat ${tone}" data-summary="${kind}" aria-expanded="${openSummary === kind}" aria-controls="summary-details">
      <span class="stat-label">${label}</span><strong class="stat-value">${value}</strong><span class="stat-hint">${openSummary === kind ? 'Showing details' : 'View details'} <span aria-hidden="true">↗</span></span>
    </button>`).join('')}
  </div>${openSummary ? summaryDetails(openSummary, rows, id) : ''}`;
};
const managerEvaluationNotice = () => {
  const count = Object.entries(db.evals).filter(([key, evaluation]) =>
    evaluationIsOpen(evaluation) && person(key.split('_')[0])?.manager === me.id).length;
  return count
    ? `<div class="notice evaluation-notice" role="status"><strong>Manager evaluation requested</strong><span>${count} employee evaluation${count === 1 ? ' is' : 's are'} waiting for your review.</span><button type="button" class="alt small" data-tab="Evaluation">Review now</button></div>`
    : '';
};
const table = (head, body) => `<div class="card table-card"><div class="table-scroll"><table>
  <thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead>
  <tbody>${body.length ? body.map(row => {
    const cells = Array.isArray(row) ? row : row.cells;
    const className = Array.isArray(row) ? '' : row.className;
    const date = Array.isArray(row) ? '' : row.date || '';
    return `<tr class="${className}" ${date ? `data-date="${esc(date)}"` : ''}>${cells.map(c => `<td>${c}</td>`).join('')}</tr>`;
  }).join('')
    : `<tr><td class="empty-state" colspan="${head.length}">No records to show for this selection.</td></tr>`}</tbody>
</table></div></div>`;
const cells = r => ({ Date: r.date, Weekday: weekday(r.date), In: clock(r.in), Out: clock(r.out), Notes: r.notes,
  'Expected workday': r.off ? 'No' : 'Yes', 'Attendance record exists': r.in === undefined ? 'No' : 'Yes',
  Delay: hm(r.delay), 'Missed day': r.missed,
  'Work-from-home allowance used': r.workFromHomeApplied ? 'Yes' : 'No',
  'Forgotten punch': r.forgotPunch ? r.forgotPunchAllowance ? 'Monthly allowance' : 'Half-day penalty' : '',
  'Forgotten-punch deduction (days)': r.forgottenPunchDeduction,
  'Penalty excluded by admin': r.excludedPenalty ? 'Yes' : 'No',
  Excused: hm(r.excused), 'Overtime used in cycle': hm(r.overtime),
  'Cycle overtime offset applied to this day': hm(r.overtimeOffset),
  Status: r.off ? 'Day off' : r.incomplete ? 'Incomplete' : '' });
const dayTable = (id, rows) => {
  const canExclude = me?.role === 'admin' && view === 'Reports';
  const head = [...(canExclude && selectionMode ? ['Select'] : []), 'Date', 'Weekday', 'Device punches',
    'Delay', 'Missed day / punch', 'Excuse / permission details', 'Excused', 'Overtime / description',
    'Overtime used in cycle', 'Cycle overtime offset applied to this day', 'Manager decisions'];
  const body = rows.map(r => {
    const evaluation = db.evals[evalKey(id, r.date)];
    const dayDecisions = decisionsFor(evaluation, r.date);
    const dayEntries = db.entries.filter(e => e.id === id && e.date === r.date
      && (!evaluation || e.at <= evaluation.at));
    const excuses = dayEntries.filter(e => e.type === 'situation');
    const overtime = dayEntries.filter(e => e.type === 'overtime');
    const punches = db.punches.filter(p => p.id === id && p.date === r.date)
      .sort((a, b) => a.time.localeCompare(b.time));
    const tone = r.missed ? 'tone-missed' : r.delay ? 'tone-delay'
      : r.excused ? 'tone-excused' : r.overtime || r.overtimeOffset ? 'tone-overtime' : '';
    const decisionStatus = decision => evaluation?.status === 'open' ? '<span class="badge neutral">Pending review</span>'
      : evaluation?.status === 'submitted' ? `<span class="badge ${decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'neutral'}">${decision === 'approve' ? 'Approved' : decision === 'reject' ? 'Rejected' : 'Not reviewed'}</span>`
      : '';
    const entryDetails = (entries, empty, decision) => entries.length
      ? entries.map(e => `<span class="ledger-entry"><strong>${esc(e.from)}–${esc(e.to)}</strong>${e.note ? `<span>${esc(e.note)}</span>` : ''}${decisionStatus(decision)}</span>`).join('')
      : `<span class="muted">${empty}</span>`;
    const punchDetails = punches.length
      ? `<span class="punch-count">${punches.length} punch${punches.length === 1 ? '' : 'es'}</span><span class="ledger-times">${punches.map(p => `${esc(p.time)}${p.site ? ` · ${esc(p.site)}` : ''}`).join(', ')}</span>`
      : '<span class="muted">No device punches</span>';
    const excuseDetails = excuses.length
      ? entryDetails(excuses, '', dayDecisions.attendance)
      : '<span class="muted">No excuse entry</span>';
    const decisions = [
      dayDecisions.attendance ? `<span class="ledger-entry"><strong>Attendance / excuses</strong>${decisionStatus(dayDecisions.attendance)}</span>` : '',
      dayDecisions.overtime ? `<span class="ledger-entry"><strong>Overtime</strong>${decisionStatus(dayDecisions.overtime)}</span>` : ''
    ].filter(Boolean).join('') || '—';
    const missedStatus = r.excludedPenalty
      ? '<span class="badge neutral">Penalty excluded by admin</span>'
      : r.workFromHomeApplied
        ? '<span class="badge approved">Work-from-home allowance used · 1 day</span>'
      : r.forgotPunch
        ? `<span class="badge ${r.forgotPunchAllowance ? 'approved' : 'tone-missed'}">${r.forgotPunchAllowance ? 'Forgotten punch · monthly allowance' : 'Forgotten punch · ½ day'}</span>${decisionStatus(dayDecisions.attendance)}`
      : r.missed
      ? `<span class="badge tone-missed">Missed · 1 day</span>${decisionStatus(dayDecisions.attendance)}`
      : r.in === undefined && !r.off && dayDecisions.attendance === 'approve'
        ? '<span class="badge tone-excused">Missed · Approved</span>'
      : r.in === undefined && !r.off && r.excused > 0
        ? `<span class="badge tone-excused">Absence excused${evaluation?.status === 'open' ? ' · Pending review' : ''}</span>${decisionStatus(dayDecisions.attendance)}`
      : '—';
    return {
      className: `ledger-row ${tone} ${selectedDays.has(r.date) ? 'selected-ledger-row' : ''}`,
      date: r.date,
      cells: [
        ...(canExclude && selectionMode
          ? [`<input type="checkbox" class="day-select" data-attendance-date="${esc(r.date)}" aria-label="Select ${esc(r.date)}" ${selectedDays.has(r.date) ? 'checked' : ''}>`]
          : []),
        `<span class="ledger-date">${esc(r.date)}</span>`,
        `${esc(weekday(r.date))}${r.currentDay ? '<span class="ledger-substatus">Current day · totals finalize tomorrow</span>' : r.off ? '<span class="ledger-substatus">Day off</span>' : r.incomplete ? '<span class="ledger-substatus">Incomplete</span>' : ''}`,
        punchDetails,
        r.delay ? `<span class="badge tone-delay">${hm(r.delay)}</span>` : '—',
        missedStatus,
        excuseDetails,
        r.excused ? `<span class="badge tone-excused">${hm(r.excused)}</span>` : '—',
        entryDetails(overtime, '—', dayDecisions.overtime),
        r.overtime ? `<span class="badge tone-overtime">${hm(r.overtime)}</span>` : '—',
        r.overtimeOffset ? `<span class="badge tone-delay">${hm(r.overtimeOffset)}</span>` : '—',
        decisions
      ]
    };
  });
  const selectionTools = canExclude ? `<div class="selection-tools card">
    <div><strong>${selectionMode ? `${selectedDays.size} day${selectedDays.size === 1 ? '' : 's'} selected` : 'Exclude attendance penalties'}</strong>
      <span class="muted">${selectionMode ? 'Only calculated delay, missed-day, and forgotten-punch penalties change. Device punches and entries are kept.' : 'Long-press a day row to start selecting days.'}</span></div>
    ${selectionMode ? `<button type="button" class="danger small" data-do="excludePenalties" ${selectedDays.size ? '' : 'disabled'}>Exclude selected penalties</button>
      <button type="button" class="alt small" data-do="restorePenalties" ${selectedDays.size ? '' : 'disabled'}>Restore selected penalties</button>
      <button type="button" class="alt small" data-do="cancelDaySelection">Cancel</button>` : ''}
  </div>` : '';
  return selectionTools + table(head, body);
};
const salaryDeductions = () => `<section class="salary-deductions">
  <div class="report-section-heading"><div><h2 class="section-heading">Salary deductions</h2><p class="muted">Every started 15 minutes of net delay equals ¼ day. Incomplete punches follow the monthly allowance. Missed days deduct one day each, reduced one-for-one by assigned work-from-home days.</p></div></div>
  ${table(['Employee', 'Expected workdays', 'Days with punches', 'Delay deduction (days)', 'Forgotten-punch deduction (days)', 'Missed days', 'WFH days used', 'Missed-day deduction (days)', 'Total deduction (days)'], staff().map(employee => {
    const rows = report(employee.id);
    const deductions = salaryDeductionBreakdown(rows);
    const wfhUsed = rows.filter(row => row.workFromHomeApplied).length;
    const expected = rows.filter(row => !row.off).length;
    const recorded = rows.filter(row => db.punches.some(punch => punch.id === employee.id && punch.date === row.date)).length;
    return [esc(employee.name), String(expected), String(recorded), deductions.delayDays.toFixed(2),
      deductions.forgottenPunchDays.toFixed(2), String(deductions.missedDays), String(wfhUsed),
      deductions.missedDays.toFixed(2),
      `<span class="badge ${deductions.totalDays ? 'tone-delay' : 'neutral'}">${deductions.totalDays.toFixed(2)} day${deductions.totalDays === 1 ? '' : 's'}</span>`];
  }))}
</section>`;
const range = () => `<div class="range-row">
  <div class="field"><label for="from">FROM</label><input type="date" id="from" min="${RETENTION_START}" value="${from}"></div>
  <div class="field"><label for="to">TO</label><input type="date" id="to" min="${RETENTION_START}" value="${to}"></div>
</div>`;
const deviceAdminToken = async () => {
  if (me?.role !== 'admin' || !auth.currentUser) throw new Error('Sign in as an administrator to manage devices.');
  return auth.currentUser.getIdToken();
};
const punchKey = (uid, date, time) => `${uid}_${date}_${time}`;
async function savePunches(records) {
  const unique = new Map(records.map(record => [punchKey(record.uid, record.date, record.time), record]));
  const existing = new Map();
  db.punches.forEach(punch => {
    const key = punchKey(punch.id, punch.date, punch.time);
    if (!existing.has(key)) existing.set(key, []);
    existing.get(key).push(punch);
  });
  const operations = [];
  unique.forEach((record, key) => {
    operations.push({
      ref: store.collection('punches').doc(key),
      data: {
        uid: record.uid,
        employeeId: record.employeeId,
        site: record.site,
        date: record.date,
        time: record.time,
        expiresAt: firebase.firestore.Timestamp.fromDate(
          new Date(`${shiftMonths(record.date, 4)}T00:00:00.000Z`)
        )
      }
    });
    (existing.get(key) || []).filter(punch => punch.key !== key).forEach(punch => {
      operations.push({ ref: store.collection('punches').doc(punch.key), delete: true });
    });
  });
  for (let index = 0; index < operations.length; index += 400) {
    const batch = store.batch();
    operations.slice(index, index + 400).forEach(operation => {
      if (operation.delete) batch.delete(operation.ref);
      else batch.set(operation.ref, operation.data);
    });
    await batch.commit();
  }
  return unique.size;
}
const deviceSyncPage = () => {
  if (!window.desktopAPI) return pageHeading('Fingerprint devices', 'Device controls are available in the Windows desktop app.')
    + '<div class="card empty-state">Open the installed desktop application to manage local fingerprint devices.</div>';
  const managers = users.filter(user => user.role === 'manager')
    .sort((left, right) => String(left.name || '').localeCompare(String(right.name || '')));
  const editing = deviceSettings.devices.find(device => device.id === editingDeviceId);
  const selected = deviceSettings.devices.find(device => device.id === selectedDeviceId) || deviceSettings.devices[0];
  const periodControls = devicePeriod === 'custom'
    ? `<div class="field"><label for="device-from">FROM</label><input id="device-from" type="date" min="${RETENTION_START}" value="${esc(deviceStart || (from < RETENTION_START ? RETENTION_START : from))}"></div>
       <div class="field"><label for="device-to">TO</label><input id="device-to" type="date" min="${RETENTION_START}" value="${esc(deviceEnd || TODAY)}"></div>`
    : '';
  const status = deviceMessage ? `<div class="notice device-message" role="status">${esc(deviceMessage)}</div>` : '';
  const deviceRows = deviceSettings.devices.length ? deviceSettings.devices.map(device =>
    `<article class="device-card card">
      <div class="device-card-heading"><div><h3>${esc(device.name)}</h3><p>${esc(device.site)} · ${esc(device.ip)}:${device.port}</p></div><span class="badge neutral">${device.hasCommKey ? 'Key stored securely' : 'Default key'}</span></div>
      <div class="device-actions">
        <button type="button" data-do="testDevice" data-device="${esc(device.id)}" class="alt small">Test connection</button>
        <button type="button" data-do="scanDeviceUsers" data-device="${esc(device.id)}" class="alt small">Sync users</button>
        <button type="button" data-do="editDevice" data-device="${esc(device.id)}" class="alt small">Edit</button>
        <button type="button" data-do="removeDevice" data-device="${esc(device.id)}" class="danger small">Delete</button>
      </div>
    </article>`).join('') : '<div class="card empty-state">No devices added yet. Add a device IP and port to get started.</div>';
  const discovered = discoveredDeviceUsers.length ? `<h2 class="section-heading">Users found on ${esc(selected?.name || 'device')}</h2>
    ${table(['Device ID', 'Name', 'Account status', 'Action'], discoveredDeviceUsers.map(user => [
      esc(user.employeeId), esc(user.name),
      user.existing ? '<span class="badge approved">Account exists</span>' : '<span class="badge tone-delay">Not in Firebase</span>',
      user.existing ? '<span class="muted">Already linked</span>' : `<button type="button" class="small" data-do="prepareEmployee" data-employee="${esc(user.employeeId)}">Create account</button>`
    ]))}` : '';
  const createEmployeeDialog = pendingProvision ? `<div class="dialog-backdrop">
    <form class="device-dialog card" id="employee-create-form">
      <h2>Create employee account</h2>
      <p>Device user <strong>${esc(pendingProvision.name)}</strong> (ID ${esc(pendingProvision.employeeId)}). The account will require a password change at first sign-in.</p>
      <div class="field"><label for="new-employee-name">FULL NAME</label><input id="new-employee-name" value="${esc(pendingProvision.name)}" required maxlength="100"></div>
      <div class="field"><label for="new-employee-brand">COMPANY BRAND</label><select id="new-employee-brand"><option value="gateworx" ${companyLogo({ fullName: pendingProvision.name }).brand === 'gateworx' ? 'selected' : ''}>Gateworx</option><option value="gatelock" ${companyLogo({ fullName: pendingProvision.name }).brand === 'gatelock' ? 'selected' : ''}>GateLock</option></select></div>
      <div class="field"><label for="new-employee-department">DEPARTMENT</label><input id="new-employee-department" maxlength="100" placeholder="e.g. Technical"></div>
      <div class="field"><label for="new-employee-manager">MANAGER</label><select id="new-employee-manager" required ${managers.length ? '' : 'disabled'}>
        <option value="">${managers.length ? 'Select a manager' : 'No manager accounts available'}</option>
        ${managers.map(manager => `<option value="${esc(manager.id)}">${esc(manager.name || manager.fullName)}</option>`).join('')}
      </select>${managers.length ? '' : '<small class="muted">Create or assign a manager account before adding this employee.</small>'}</div>
      <div class="field"><label for="new-employee-username">LOGIN USERNAME</label><input id="new-employee-username" value="${esc(pendingProvision.username)}" required maxlength="60" autocomplete="off"></div>
      <div class="field"><label for="new-employee-password">TEMPORARY PASSWORD</label><input id="new-employee-password" type="password" required minlength="6" autocomplete="new-password"></div>
      <div class="device-actions"><button type="button" class="alt" data-do="cancelEmployee">Cancel</button><button type="submit">Create account</button></div>
    </form>
  </div>` : '';
  return pageHeading('Fingerprint devices', 'Manage local device connections, discover employees, and fetch attendance records.')
    + status
    + `<section class="card device-credential">
       <div><h2>Firebase administrator credentials</h2><p>Selected service-account JSON stays on this computer and is never included in the installer.</p>
       <span class="badge ${deviceSettings.credentialConfigured ? 'approved' : 'neutral'}">${deviceSettings.credentialConfigured ? `Configured · ${esc(deviceSettings.credentialFileName)}` : 'Not configured'}</span></div>
       <button type="button" class="alt" data-do="selectDeviceCredential">${deviceSettings.credentialConfigured ? 'Change local credential' : 'Select credential file'}</button>
      </section>
      <section class="device-layout">
        <div><h2 class="section-heading">${editing ? 'Edit fingerprint device' : 'Add fingerprint device'}</h2>
          <div class="card form-card device-form">
            <div class="field"><label for="device-name">DEVICE NAME</label><input id="device-name" value="${esc(editing?.name || '')}" placeholder="Main office" maxlength="80"></div>
            <div class="field"><label for="device-site">SITE CODE</label><input id="device-site" value="${esc(editing?.site || '')}" placeholder="A" maxlength="30"></div>
            <div class="field"><label for="device-ip">IP ADDRESS</label><input id="device-ip" value="${esc(editing?.ip || '')}" placeholder="192.168.1.201" inputmode="decimal"></div>
            <div class="field"><label for="device-port">PORT</label><input id="device-port" type="number" min="1" max="65535" value="${editing?.port || 4370}"></div>
            <div class="field grow"><label for="device-key">COMMUNICATION KEY</label><input id="device-key" inputmode="numeric" placeholder="${editing?.hasCommKey ? 'Saved securely; blank keeps current key' : '0 (default)'}"></div>
            <div class="device-actions"><button type="button" data-do="${editing ? 'updateDevice' : 'addDevice'}">${editing ? 'Save changes' : 'Add device'}</button>${editing ? '<button type="button" class="alt" data-do="cancelDeviceEdit">Cancel</button>' : ''}</div>
          </div>
        </div>
        <div><h2 class="section-heading">Saved devices</h2><div class="device-list">${deviceRows}</div></div>
      </section>
      <h2 class="section-heading">Fetch attendance records</h2>
      <div class="card toolbar device-fetch">
        <div class="field"><label for="fetch-device">DEVICE</label><select id="fetch-device">${deviceSettings.devices.map(device => `<option value="${esc(device.id)}" ${selected?.id === device.id ? 'selected' : ''}>${esc(device.name)} · ${esc(device.site)}</option>`).join('')}</select></div>
        <div class="field"><label for="device-period">DURATION</label><select id="device-period"><option value="1" ${devicePeriod === '1' ? 'selected' : ''}>Today</option><option value="7" ${devicePeriod === '7' ? 'selected' : ''}>Last 7 days</option><option value="30" ${devicePeriod === '30' ? 'selected' : ''}>Last 30 days</option><option value="custom" ${devicePeriod === 'custom' ? 'selected' : ''}>Custom dates</option></select></div>
        ${periodControls}<button type="button" data-do="fetchDeviceRecords" ${selected ? '' : 'disabled'}>Fetch and sync records</button>
      </div>${discovered}${createEmployeeDialog}`;
};
const userEntries = (id, a, b) => db.entries
  .filter(e => e.id === id && (!a || e.date >= a) && (!b || e.date <= b))
  .sort((x, y) => y.date.localeCompare(x.date) || y.at - x.at);
const entriesTable = (entries, canDelete = false) => table(
  ['Type', 'Date', 'From', 'To', 'Note', ...(canDelete ? ['Actions'] : [])],
  entries.map(e => [
    `<span class="badge ${e.type === 'situation' ? 'tone-excused' : 'tone-overtime'}">${e.type === 'situation' ? 'Excuse / permission' : 'Overtime'}</span>`,
    esc(e.date), esc(e.from), esc(e.to), `<span class="note-text" title="${esc(e.note)}">${esc(e.note || '—')}</span>`,
    ...(canDelete ? [`<button class="danger small" data-do="deleteEntry" data-entry="${esc(e.key)}" aria-label="Delete ${esc(e.type)} for ${esc(e.date)}">Delete</button>`] : [])
  ])
);
const emailReportsPage = () => {
  if (!window.desktopAPI) return pageHeading('Email attendance reports', 'Available in the Windows desktop app.')
    + '<div class="card empty-state">Open the Windows desktop application to configure and send attendance reports.</div>';
  const employees = staff();
  const status = emailMessage ? `<div class="notice email-message" role="status">${esc(emailMessage)}</div>` : '';
  const rows = employees.map(employee => {
    const config = mailSettings.employees?.[employee.id] || {};
    return [
      `<strong>${esc(employee.name)}</strong><span class="ledger-substatus">${esc(employee.employeeId || employee.id)}</span>`,
      `<input class="email-recipient" type="email" data-employee="${esc(employee.id)}" value="${esc(config.to || '')}" placeholder="employee@example.com" aria-label="Recipient email for ${esc(employee.name)}">`,
      `<input class="email-manager-cc" type="email" data-employee="${esc(employee.id)}" value="${esc(config.cc || '')}" placeholder="manager@example.com" aria-label="Manager CC for ${esc(employee.name)}">`,
      `<button type="button" class="small" data-do="sendAttendanceEmail" data-employee="${esc(employee.id)}">Send report</button>`
    ];
  });
  return pageHeading('Email attendance reports', 'Configure a Workspace sender and send each employee their selected-period attendance details.')
    + status
    + `<section class="card form-card email-settings">
      <div class="field"><label for="mail-sender">WORKSPACE SENDER ADDRESS</label><input id="mail-sender" type="email" value="${esc(mailSettings.sender || '')}" placeholder="attendance@company.com" autocomplete="off"></div>
      <div class="field grow"><label for="mail-app-password">GOOGLE APP PASSWORD</label><input id="mail-app-password" type="password" placeholder="${mailSettings.passwordConfigured ? 'Saved securely; blank keeps the current password' : 'Enter the Workspace App Password'}" autocomplete="new-password"></div>
      <div class="device-actions"><button type="button" data-do="saveEmailSettings">Save email settings</button><button type="button" class="alt" data-do="clearEmailPassword" ${mailSettings.passwordConfigured ? '' : 'disabled'}>Forget saved password</button></div>
      <p class="muted email-help">Mail is sent directly by the desktop app over TLS. The App Password is encrypted in this Windows user profile and is never returned to this page or sent to Firestore. Administrator verification uses the local Firebase service-account file selected under Fingerprint devices.</p>
      <span class="badge ${mailSettings.passwordConfigured ? 'approved' : 'neutral'}">${mailSettings.passwordConfigured ? 'App Password saved securely' : 'App Password required to send'}</span>
    </section>
    <div class="card toolbar email-period">
      <div class="field"><label for="email-from">REPORT FROM</label><input id="email-from" type="date" min="${RETENTION_START}" max="${TODAY}" value="${esc(emailFrom)}"></div>
      <div class="field"><label for="email-to">REPORT TO</label><input id="email-to" type="date" min="${RETENTION_START}" max="${TODAY}" value="${esc(emailTo)}"></div>
      <p class="muted">Each email includes expected-versus-recorded attendance days, the deduction breakdown, and the employee’s daily punches, delay, missed-day/incomplete-punch status, excuses, overtime, and manager decisions.</p>
    </div>
    <h2 class="section-heading">Employee recipients</h2>
    ${table(['Employee', 'Recipient', 'Manager CC', 'Action'], rows)}`;
};
async function updatePenaltyExclusions(exclude) {
  if (me?.role !== 'admin' || !who) throw new Error('Sign in as an administrator and select an employee first.');
  const dates = [...selectedDays].sort();
  if (!dates.length) throw new Error('Select at least one attendance day.');
  const verb = exclude ? 'exclude calculated penalties for' : 'restore calculated penalties for';
  if (!await confirmAction(`This will ${verb} ${dates.length} selected day${dates.length === 1 ? '' : 's'}. Punch records and entered excuses/overtime will not be deleted. Continue?`)) return;
  for (let index = 0; index < dates.length; index += 400) {
    const batch = store.batch();
    dates.slice(index, index + 400).forEach(date => {
      const ref = store.collection('attendanceAdjustments').doc(`${who}_${date}`);
      if (exclude) batch.set(ref, {
        uid: who, date, excludePenalty: true,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      else batch.delete(ref);
    });
    await batch.commit();
  }
  selectedDays.clear();
  selectionMode = false;
}
const views = {
  'Enter excuse': () => pageHeading('Please enter an excuse/permission!', '')
    + `<div class="card form-card">
      <div class="field"><label for="type">ENTRY TYPE</label><select id="type"><option value="situation">Excuse / permission</option><option value="overtime">Overtime</option></select></div>
      <div class="field"><label for="date">DATE</label><input type="date" id="date" value="${TODAY}"></div>
      <div class="field"><label for="a">FROM</label><input type="time" id="a" value="09:00"></div>
      <div class="field"><label for="b">TO</label><input type="time" id="b" value="10:00"></div>
      <div class="field grow"><label for="note">NOTE</label><input id="note" placeholder="What happened and why?"></div>
      <button data-do="add">Save entry</button></div>
      <p class="notice">Excuses immediately cover overlapping delay minutes. Verified overtime is pooled within the 25th–24th cycle and offsets remaining delay minute-for-minute; it is not a separate credit. Overtime must be supported by recorded punches. Manager rejection restores the canceled delay.</p>
      <h2 class="section-heading">Recent entries</h2>${entriesTable(userEntries(me.id).slice(0, 10), true)}`,
  'My time': () => pageHeading('My attendance', 'Review your recorded punches, daily attendance calculations, excuses, and overtime.')
    + geofencePunchPanel() + range() + workFromHomeSummary(me.id) + summary(report(me.id), me.id) + `<h2 class="section-heading">Daily attendance</h2>` + dayTable(me.id, report(me.id))
    + `<h2 class="section-heading">Excuses and overtime entered</h2>` + entriesTable(userEntries(me.id, from, to), true),
  'My team': () => pageHeading('My team', 'A summary of attendance and overtime for your team.')
    + managerEvaluationNotice()
    + range() + `<h2 class="section-heading">Team attendance summary</h2>` + table(['Employee', 'Net delay', 'Missed days', 'Excused', 'Delay offset (overtime)'], team().map(u => {
      const r = report(u.id);
      return [esc(u.name), `<span class="badge tone-delay">${hm(total(r, 'delay'))}</span>`, `<span class="badge tone-missed">${total(r, 'missed')}</span>`,
        `<span class="badge tone-excused">${hm(total(r, 'excused'))}</span>`, `<span class="badge tone-overtime">${hm(total(r, 'overtime'))}</span>`];
    }))     + `<h2 class="section-heading">Overtime entries</h2>` + table(['Employee', 'Date', 'Weekday', 'From', 'To', 'Note'], db.entries.filter(e => e.type === 'overtime' && e.date >= from && e.date <= to && person(e.id)?.manager === me.id)
      .map(e => [esc(person(e.id).name), esc(e.date), esc(weekday(e.date)), esc(e.from), esc(e.to), `<span class="note-text" title="${esc(e.note)}">${esc(e.note || '—')}</span>`]))
    + `<div class="toolbar card employee-filter">
      <div class="field grow"><label for="manager-who">EMPLOYEE ATTENDANCE DETAILS</label><select id="manager-who">${team().map(employee => `<option value="${esc(employee.id)}" ${employee.id === currentTeamMemberId() ? 'selected' : ''}>${esc(employee.name)}</option>`).join('')}</select></div>
    </div>`
    + (currentTeamMemberId() ? workFromHomeSummary(currentTeamMemberId())
      + summary(report(currentTeamMemberId()), currentTeamMemberId())
      + `<div class="report-section-heading"><h2 class="section-heading">Attendance details for ${esc(person(currentTeamMemberId())?.name || '')}</h2><span class="report-period">${esc(from)} – ${esc(to)}</span></div>`
      + dayTable(currentTeamMemberId(), report(currentTeamMemberId())) : '<div class="card empty-state">No employees are assigned to this manager.</div>'),
  Evaluation: () => {
    const openReviews = Object.entries(db.evals).filter(([key, evaluation]) =>
      evaluationIsOpen(evaluation) && person(key.split('_')[0])?.manager === me.id);
    return pageHeading('Attendance evaluation', 'Review attendance, excuse/permission, and overtime requests for your team.')
      + managerEvaluationNotice()
      + (openReviews.map(([key, evaluation]) => {
        const [id, start] = key.split('_');
        const reviewRows = report(id, ...cycleOf(start)).filter(row => {
          const entries = db.entries.filter(entry => entry.id === id && entry.date === row.date
            && (!evaluation || entry.at <= evaluation.at));
          return row.review || entries.some(entry => entry.type === 'situation' || entry.type === 'overtime');
        });
        const lines = reviewRows.map(row => {
          const entries = db.entries.filter(entry => entry.id === id && entry.date === row.date
            && (!evaluation || entry.at <= evaluation.at));
          const excuses = entries.filter(entry => entry.type === 'situation');
          const overtime = entries.filter(entry => entry.type === 'overtime');
          const decisions = decisionsFor(evaluation, row.date);
          const selection = (category, value) => `<div class="approval-actions" role="group" aria-label="${category} decision for ${esc(row.date)}">
            <input type="checkbox" class="approval-select" data-eval-select data-k="${esc(key)}" data-d="${esc(row.date)}" data-category="${category}" checked aria-label="Include ${category} decision for ${esc(row.date)}">
            <button type="button" class="small approval-choice approve-choice" data-eval-choice="approve" data-k="${esc(key)}" data-d="${esc(row.date)}" data-category="${category}" aria-pressed="${value === 'approve'}">Approve</button>
            <button type="button" class="small approval-choice reject-choice" data-eval-choice="reject" data-k="${esc(key)}" data-d="${esc(row.date)}" data-category="${category}" aria-pressed="${value === 'reject'}">Reject</button>
          </div>`;
          const entryText = list => list.length
            ? list.map(entry => `${esc(entry.from)}–${esc(entry.to)}${entry.note ? ` · ${esc(entry.note)}` : ''}`).join('<br>')
            : '<span class="muted">—</span>';
          const attendanceReason = row.missed
            ? '<span class="badge tone-missed">Missed day · 1 day</span>'
            : row.workFromHomeApplied
              ? '<span class="badge approved">Work-from-home allowance used · 1 day</span>'
            : row.in === undefined && row.excused
              ? '<span class="badge tone-excused">Absence excused</span>'
              : row.incomplete ? '<span class="badge neutral">One punch only</span>'
                : `<span class="badge tone-delay">Net delay ${hm(row.delay)}</span><span class="ledger-substatus">Excused ${hm(row.excused)} · cycle offset applied ${hm(row.overtimeOffset)}</span>`;
          return [
            esc(row.date), esc(weekday(row.date)), esc(clock(row.in)), esc(clock(row.out)),
            attendanceReason,
            entryText(excuses),
            row.review || excuses.length ? selection('attendance', decisions.attendance) : '<span class="muted">Not required</span>',
            entryText(overtime),
            overtime.length ? selection('overtime', decisions.overtime) : '<span class="muted">Not required</span>'
          ];
        });
        return `<section class="evaluation-employee" data-evaluation-key="${esc(key)}">
          <div class="evaluation-employee-heading">
            <h3>${esc(person(id)?.name || id)}, cycle from ${esc(start)}</h3>
            <div class="evaluation-bulk-actions">
              <button type="button" class="alt small" data-do="selectEvaluationItems" data-selection="all" data-k="${esc(key)}">Select all</button>
              <button type="button" class="alt small" data-do="selectEvaluationItems" data-selection="none" data-k="${esc(key)}">Clear selection</button>
              <button type="button" class="small approve-choice" data-do="applyEvaluationDecision" data-decision="approve" data-k="${esc(key)}">Approve selected</button>
              <button type="button" class="small reject-choice" data-do="applyEvaluationDecision" data-decision="reject" data-k="${esc(key)}">Reject selected</button>
            </div>
          </div>`
          + '<p class="evaluation-selection-help">Items are selected by default. Uncheck exceptions, apply a decision to the selected items, then submit when every item has a decision.</p>'
          + table(['Date', 'Weekday', 'In', 'Out', 'Attendance and offsets', 'Excuse / permission', 'Attendance decision', 'Overtime requests', 'Overtime decision'], lines)
          + `<div class="toolbar"><button data-do="submit" data-k="${esc(key)}">Submit evaluation</button></div></section>`;
      }).join('') || '<div class="card empty-state">There are no attendance evaluations waiting for you.</div>');
  },
  Reports: () => pageHeading('Attendance report', 'Select an employee and date range to review every stored punch and the calculated attendance details.')
    + `<div class="toolbar filterbar card">
       <div class="field employee-filter"><label for="who">EMPLOYEE</label><select id="who">${staff().map(u => `<option value="${esc(u.id)}" ${u.id === who ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></div>
       <div class="field date-filter"><label for="from">FROM</label><input type="date" id="from" min="${RETENTION_START}" value="${from}"></div>
       <div class="field date-filter"><label for="to">TO</label><input type="date" id="to" min="${RETENTION_START}" value="${to}"></div>
       <div class="filter-actions"><button data-do="calculateDeductions" class="alt">${showDeductions ? 'Hide salary deductions' : 'Calculate salary deductions'}</button><button data-do="start">Notify managers &amp; start evaluation</button><button data-do="closeEvaluation" class="alt">Close evaluation</button><button data-do="export" class="alt">Export Excel</button><button data-do="reopen" class="alt">Reopen selected evaluation</button></div>
       <span class="badge neutral">Evaluation: ${esc(db.evals[evalKey(who, from)]?.status || 'not started')}</span></div>`
    + (showDeductions ? salaryDeductions() : '')
    + summary(report(who), who) + `<div class="report-section-heading"><h2 class="section-heading">Attendance details</h2><span class="report-period">${esc(from)} – ${esc(to)}</span></div>` + dayTable(who, report(who)),
  'Fingerprint devices': deviceSyncPage,
  'Email reports': emailReportsPage,
  'Work from home': () => pageHeading('Work-from-home allowances', 'Set each employee’s one-time allowance. Allowance days automatically cover missed days one-for-one and are recorded against the covered date.')
    + table(['Employee', 'Allowed days', 'Used days', 'Remaining', 'Save allowance'], staff().map(employee => {
      const allowance = workFromHomeAllowance(employee.id);
      const used = [...new Set(allowance.usedDates || [])].length;
      return [
        esc(employee.name),
        `<input class="wfh-allowance" type="number" min="0" max="365" step="1" data-employee="${esc(employee.id)}" value="${Number(allowance.allowedDays) || 0}" aria-label="Allowed work-from-home days for ${esc(employee.name)}">`,
        String(used),
        String(Math.max(0, (Number(allowance.allowedDays) || 0) - used)),
        `<div class="device-actions"><button type="button" class="small" data-do="saveWorkFromHomeAllowance" data-employee="${esc(employee.id)}">Save</button><button type="button" class="danger small" data-do="deleteWorkFromHomeAllowance" data-employee="${esc(employee.id)}">Delete</button></div>`
      ];
    })),
  'Import and holidays': () => pageHeading('Data and holidays', 'Import fingerprint attendance records and maintain company holidays.')
    + `<h2 class="section-heading">Import punch records</h2><div class="card toolbar"><div class="field grow"><label for="file">EXCEL WORKBOOK (.XLSX)</label><input type="file" id="file" accept=".xlsx"></div><button data-do="template" class="alt">Download template</button></div>
    <h2 class="section-heading">Company holidays</h2><div class="card toolbar"><div class="field"><label for="hol">HOLIDAY DATE</label><input type="date" id="hol"></div><button data-do="holiday">Add holiday</button></div>
    <div class="card toolbar"><span class="muted">Added dates</span><strong>${db.holidays.length ? db.holidays.map(esc).join(', ') : 'No holidays added yet.'}</strong></div>`
};
function render() {
  const own = me.role === 'employee' || (me.role === 'manager' && me.employeeId);
  const tabs = me.role === 'admin' ? ['Reports', 'Work from home', ...(window.desktopAPI ? ['Fingerprint devices', 'Email reports'] : []), 'Import and holidays']
    : [...(own ? ['Enter excuse', 'My time'] : []), ...(me.role === 'manager' ? ['My team', 'Evaluation'] : [])];
  if (!tabs.includes(view)) view = tabs[0];
  if (me.role === 'manager') currentTeamMemberId();
  const pending = Object.entries(db.evals).filter(([key, evaluation]) =>
  evaluationIsOpen(evaluation) && person(key.split('_')[0])?.manager === me.id).length;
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
function notify(message, kind = 'success') {
  let container = document.querySelector('.toast-stack');
  if (!container) {
    container = document.createElement('div');
    container.className = 'toast-stack';
    container.setAttribute('aria-live', 'polite');
    container.setAttribute('aria-relevant', 'additions');
    document.body.append(container);
  }
  const toast = document.createElement('div');
  toast.className = `toast-message toast-${kind}`;
  toast.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  toast.innerHTML = `<span>${esc(message)}</span><button type="button" class="toast-close" aria-label="Dismiss notification">×</button>`;
  container.append(toast);
  const dismiss = () => toast.remove();
  toast.querySelector('.toast-close').addEventListener('click', dismiss);
  setTimeout(dismiss, kind === 'error' ? 7000 : 4500);
}
function confirmAction(message, title = 'Please confirm') {
  return new Promise(resolve => {
    const backdrop = document.createElement('div');
    backdrop.className = 'notification-backdrop';
    backdrop.innerHTML = `<section class="notification-dialog card" role="alertdialog" aria-modal="true" aria-labelledby="notification-title" aria-describedby="notification-message">
      <span class="notification-icon" aria-hidden="true">?</span>
      <h2 id="notification-title">${esc(title)}</h2><p id="notification-message">${esc(message)}</p>
      <div class="notification-actions"><button type="button" class="alt" data-confirm="no">Cancel</button><button type="button" data-confirm="yes">Continue</button></div>
    </section>`;
    const finish = answer => {
      document.removeEventListener('keydown', onKeyDown);
      backdrop.remove();
      resolve(answer);
    };
    const onKeyDown = event => {
      if (event.key === 'Escape') finish(false);
    };
    backdrop.addEventListener('click', event => {
      if (event.target === backdrop) finish(false);
    });
    backdrop.querySelector('[data-confirm="no"]').addEventListener('click', () => finish(false));
    backdrop.querySelector('[data-confirm="yes"]').addEventListener('click', () => finish(true));
    document.addEventListener('keydown', onKeyDown);
    document.body.append(backdrop);
    backdrop.querySelector('[data-confirm="yes"]').focus();
  });
}
const actions = {
  logout: () => auth.signOut().then(() => location.reload()),
  async checkGeofenceLocation() {
    if (!auth.currentUser || !['employee', 'manager'].includes(me?.role) || !me.employeeId) {
      throw new Error('This account is not set up to record employee attendance punches.');
    }
    if (!navigator.geolocation) {
      geofenceMessage = { error: true, text: 'This browser cannot provide location. Try an up-to-date browser such as Safari or Chrome over HTTPS.' };
      render();
      return;
    }
    geofenceBusy = true;
    geofenceMessage = null;
    render();
    try {
      const position = await new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(
        resolve,
        error => reject(error),
        { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }
      ));
      const { latitude, longitude, accuracy } = position.coords;
      const location = AttendanceGeofence.assessLocation(latitude, longitude, accuracy);
      const accuracyStatus = location.accuracyAccepted ? 'GPS accuracy is acceptable' : 'GPS accuracy is too low';
      const radiusStatus = location.withinRadius ? 'inside the allowed radius' : 'outside the allowed radius';
      geofenceMessage = {
        error: !location.canPunch,
        text: `Location check only — no punch recorded. GPS accuracy: about ${Math.round(location.accuracy)} m (${accuracyStatus}; limit ${AttendanceGeofence.maxAccuracyMeters} m). Nearest site: ${location.name}, about ${Math.round(location.distance)} m away (${radiusStatus}; limit ${AttendanceGeofence.allowedRadiusMeters} m). ${location.canPunch ? 'This reading is eligible for a punch.' : 'A punch would not be accepted here.'}`
      };
    } catch (error) {
      const message = error.code === 1
        ? 'Location permission was denied. Allow location access for this site in iPhone Settings, then try again.'
        : error.code === 2
          ? 'Your phone could not determine your location. Move to an area with a clearer GPS signal and try again.'
          : error.code === 3
            ? 'Location lookup timed out. Check that Location Services are enabled and try again.'
            : error.message || 'Location could not be checked. Please try again.';
      geofenceMessage = { error: true, text: message };
    } finally {
      geofenceBusy = false;
      render();
    }
  },
  async submitGeofencePunch() {
    if (!auth.currentUser || !['employee', 'manager'].includes(me?.role) || !me.employeeId) {
      throw new Error('This account is not set up to record employee attendance punches.');
    }
    if (!navigator.geolocation) {
      geofenceMessage = { error: true, text: 'This browser cannot provide location. Try an up-to-date browser such as Safari or Chrome over HTTPS.' };
      render();
      return;
    }
    geofenceBusy = true;
    geofenceMessage = null;
    render();
    try {
      const position = await new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(
        resolve,
        error => reject(error),
        { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }
      ));
      const { latitude, longitude, accuracy } = position.coords;
      const nearestSite = AttendanceGeofence.nearestAllowedSite(latitude, longitude, accuracy);
      const { date, time } = AttendanceGeofence.cairoDateTime(new Date());
      const punchType = AttendanceGeofence.punchType(time);
      const reference = store.collection('punches').doc(`${auth.currentUser.uid}_${date}_${time}`);
      const alreadyRecorded = await store.runTransaction(async transaction => {
        const existing = await transaction.get(reference);
        if (existing.exists) return true;
        transaction.set(reference, {
          uid: auth.currentUser.uid,
          employeeId: String(me.employeeId),
          site: nearestSite.name,
          date,
          time,
          punchType,
          source: 'geofence',
          locationAccuracyMeters: Math.round(accuracy),
          distanceFromSiteMeters: Math.round(nearestSite.distance),
          recordedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
        return false;
      });
      const verb = alreadyRecorded ? 'A punch was already recorded' : 'Punch recorded';
      geofenceMessage = {
        error: false,
        text: `${verb}: ${punchType === 'in' ? 'Punch in' : 'Punch out'} at ${nearestSite.name}, ${time} Egypt time. Location accuracy ${Math.round(accuracy)} m.`
      };
      await load();
    } catch (error) {
      const message = error.code === 1
        ? 'Location permission was denied. Allow location access for this site in iPhone Settings, then try again.'
        : error.code === 2
          ? 'Your phone could not determine your location. Move to an area with a clearer GPS signal and try again.'
          : error.code === 3
            ? 'Location lookup timed out. Check that Location Services are enabled and try again.'
            : error.code === 'permission-denied'
              ? 'Firestore rejected the punch. Make sure the updated Firestore rules are deployed and try again.'
            : error.message || 'Punch could not be verified. Please try again.';
      geofenceMessage = { error: true, text: message };
      render();
    } finally {
      geofenceBusy = false;
      render();
    }
  },
  async saveEmailSettings() {
    const employees = {};
    document.querySelectorAll('.email-recipient').forEach(input => {
      const uid = input.dataset.employee;
      employees[uid] = { ...(employees[uid] || {}), to: input.value.trim() };
    });
    document.querySelectorAll('.email-manager-cc').forEach(input => {
      const uid = input.dataset.employee;
      employees[uid] = { ...(employees[uid] || {}), cc: input.value.trim() };
    });
    mailSettings = await window.desktopAPI.saveEmailSettings({
      adminToken: await deviceAdminToken(),
      sender: $('#mail-sender').value.trim(),
      appPassword: $('#mail-app-password').value,
      employees
    });
    emailMessage = 'Sender and employee email addresses were saved on this computer. The App Password is encrypted.';
  },
  async clearEmailPassword() {
    if (!mailSettings.passwordConfigured) return;
    if (!await confirmAction('Forget the encrypted Google App Password saved in this Windows user profile?')) return;
    mailSettings = await window.desktopAPI.clearEmailPassword({ adminToken: await deviceAdminToken() });
    emailMessage = 'The saved App Password was removed from this computer.';
  },
  async sendAttendanceEmail(el) {
    const employee = person(el.dataset.employee);
    if (!employee) throw new Error('Select an employee before sending an attendance report.');
    if (!emailFrom || !emailTo || emailFrom > emailTo || emailFrom < RETENTION_START || emailTo > TODAY) {
      throw new Error(`Choose a valid report range within the retained attendance period (${RETENTION_START} through ${TODAY}).`);
    }
    await actions.saveEmailSettings();
    const rows = report(employee.id, emailFrom, emailTo).map(row => {
      const evaluation = db.evals[evalKey(employee.id, row.date)];
      const decisions = decisionsFor(evaluation, row.date);
      const entries = db.entries.filter(entry => entry.id === employee.id && entry.date === row.date
        && (!evaluation || entry.at <= evaluation.at));
      const formatEntries = type => entries.filter(entry => entry.type === type)
        .map(entry => ({ from: entry.from, to: entry.to, note: entry.note || '' }));
      const punches = db.punches.filter(punch => punch.id === employee.id && punch.date === row.date)
        .sort((left, right) => left.time.localeCompare(right.time))
        .map(punch => ({ time: punch.time, site: punch.site || '' }));
      return {
        date: row.date, weekday: weekday(row.date), punches,
        expectedWorkday: !row.off,
        delayMinutes: row.delay, missedDays: row.missed,
        forgottenPunch: row.forgotPunch,
        forgottenPunchAllowance: row.forgotPunchAllowance,
        forgottenPunchDeduction: row.forgottenPunchDeduction,
        excludedPenalty: row.excludedPenalty,
        excusedMinutes: row.excused, overtimeMinutes: row.overtime,
        overtimeOffsetMinutes: row.overtimeOffset,
        situations: formatEntries('situation'), workFromHomeApplied: row.workFromHomeApplied,
        overtimeEntries: formatEntries('overtime'),
        attendanceDecision: decisions.attendance, overtimeDecision: decisions.overtime,
        evaluationStatus: evaluation?.status || ''
      };
    });
    const result = await window.desktopAPI.sendAttendanceEmail({
      adminToken: await deviceAdminToken(),
      employeeUid: employee.id,
      employeeName: employee.name,
      employeeId: employee.employeeId || employee.id,
      from: emailFrom,
      to: emailTo,
      rows
    });
    emailMessage = `Attendance report sent to ${result.recipient}; the employee’s manager was copied.`;
  },
  async saveWorkFromHomeAllowance(el) {
    const employee = person(el.dataset.employee);
    const input = document.querySelector(`.wfh-allowance[data-employee="${CSS.escape(el.dataset.employee)}"]`);
    const allowedDays = Number(input?.value);
    if (!employee || !Number.isInteger(allowedDays) || allowedDays < 0 || allowedDays > 365) {
      throw new Error('Enter an allowed work-from-home day count from 0 to 365.');
    }
    const existing = workFromHomeAllowance(employee.id);
    await store.collection('workFromHomeAllowances').doc(employee.id).set({
      uid: employee.id,
      allowedDays,
      usedDates: existing.usedDates || [],
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    notify(`Saved ${allowedDays} work-from-home day${allowedDays === 1 ? '' : 's'} for ${employee.name}.`);
  },
  async deleteWorkFromHomeAllowance(el) {
    const employee = person(el.dataset.employee);
    if (!employee) throw new Error('Select a valid employee first.');
    if (!await confirmAction(`Delete ${employee.name}’s work-from-home allowance? Previously covered missed days will be counted again.`)) return;
    await store.collection('workFromHomeAllowances').doc(employee.id).delete();
    notify(`Removed ${employee.name}’s work-from-home allowance.`);
  },
  excludePenalties() { return updatePenaltyExclusions(true); },
  restorePenalties() { return updatePenaltyExclusions(false); },
  cancelDaySelection() { selectedDays.clear(); selectionMode = false; },
  async selectDeviceCredential() {
    const selected = await window.desktopAPI.selectServiceAccount();
    if (!selected) return;
    deviceSettings = { ...deviceSettings, ...selected };
    deviceMessage = 'Firebase administrator credential selected locally.';
  },
  async addDevice() {
    const commKey = $('#device-key').value.trim() || '0';
    deviceSettings.devices = await window.desktopAPI.saveDevice({
      name: $('#device-name').value, site: $('#device-site').value,
      ip: $('#device-ip').value, port: $('#device-port').value,
      commKey, adminToken: await deviceAdminToken()
    });
    selectedDeviceId = deviceSettings.devices.at(-1)?.id || '';
    editingDeviceId = '';
    deviceMessage = 'Fingerprint device added.';
  },
  async updateDevice() {
    const commKey = $('#device-key').value.trim();
    deviceSettings.devices = await window.desktopAPI.saveDevice({
      id: editingDeviceId, name: $('#device-name').value, site: $('#device-site').value,
      ip: $('#device-ip').value, port: $('#device-port').value,
      ...(commKey ? { commKey } : {}), adminToken: await deviceAdminToken()
    });
    selectedDeviceId = editingDeviceId;
    editingDeviceId = '';
    deviceMessage = 'Fingerprint device updated.';
  },
  async removeDevice(el) {
    const device = deviceSettings.devices.find(item => item.id === el.dataset.device);
    if (!device || !await confirmAction(`Delete ${device.name} from this computer?`)) return;
    deviceSettings.devices = await window.desktopAPI.deleteDevice({
      id: device.id, adminToken: await deviceAdminToken()
    });
    if (selectedDeviceId === device.id) selectedDeviceId = deviceSettings.devices[0]?.id || '';
    discoveredDeviceUsers = [];
    deviceMessage = `${device.name} was deleted.`;
  },
  editDevice(el) {
    editingDeviceId = el.dataset.device;
    deviceMessage = '';
  },
  cancelDeviceEdit() { editingDeviceId = ''; },
  async testDevice(el) {
    selectedDeviceId = el.dataset.device;
    const result = await window.desktopAPI.runDeviceOperation({
      op: 'test-device', deviceId: selectedDeviceId, adminToken: await deviceAdminToken()
    });
    deviceMessage = result.connected ? 'Device connection successful.' : 'Device did not respond.';
  },
  async scanDeviceUsers(el) {
    selectedDeviceId = el.dataset.device;
    const result = await window.desktopAPI.runDeviceOperation({
      op: 'scan-users', deviceId: selectedDeviceId, adminToken: await deviceAdminToken()
    });
    const known = new Set(users.filter(user => user.employeeId).map(user => String(user.employeeId)));
    discoveredDeviceUsers = result.users.map(user => ({
      ...user,
      existing: known.has(String(user.employeeId)),
      username: String(user.employeeId).toLowerCase().replace(/[^a-z0-9._-]/g, '')
    }));
    const missing = discoveredDeviceUsers.filter(user => !user.existing).length;
    deviceMessage = `Found ${result.users.length} device users; ${missing} need Firebase accounts. Create accounts individually to set their temporary passwords.`;
  },
  prepareEmployee(el) {
    pendingProvision = discoveredDeviceUsers.find(user => user.employeeId === el.dataset.employee) || null;
  },
  cancelEmployee() { pendingProvision = null; },
  async createEmployee() {
    if (!pendingProvision) throw new Error('Scan a device and select an unmatched user first.');
    const fullName = $('#new-employee-name').value.trim();
    const brand = $('#new-employee-brand').value;
    const department = $('#new-employee-department').value.trim();
    const managerUid = $('#new-employee-manager').value;
    const username = $('#new-employee-username').value.trim().toLowerCase();
    const password = $('#new-employee-password').value;
    if (!['gateworx', 'gatelock'].includes(brand)) throw new Error('Choose a valid company brand.');
    if (!managerUid || !users.some(user => user.id === managerUid && user.role === 'manager')) {
      throw new Error('Select an existing manager for this employee.');
    }
    if (password.length < 6) throw new Error('Temporary passwords must be at least 6 characters.');
    const result = await window.desktopAPI.runDeviceOperation({
      op: 'create-employee',
      deviceId: selectedDeviceId,
      employeeId: pendingProvision.employeeId,
      fullName,
      brand,
      department,
      managerUid,
      username,
      password,
      adminToken: await deviceAdminToken()
    });
    discoveredDeviceUsers = discoveredDeviceUsers.map(user => user.employeeId === result.employeeId
      ? { ...user, existing: true, username: result.username } : user);
    pendingProvision = null;
    deviceMessage = `Created Firebase account ${result.username} for employee ${result.employeeId}. The user will be asked to change their temporary password at first sign-in.`;
  },
  async fetchDeviceRecords() {
    const deviceId = $('#fetch-device').value;
    if (!deviceId) throw new Error('Add a fingerprint device before fetching records.');
    selectedDeviceId = deviceId;
    let startDate, endDate;
    if (devicePeriod === 'custom') {
      startDate = $('#device-from').value;
      endDate = $('#device-to').value;
      if (!startDate || !endDate || startDate < RETENTION_START || startDate > endDate) {
        throw new Error(`Choose a valid date range within the four-month retention period (from ${RETENTION_START}).`);
      }
    } else {
      const daysBack = Number(devicePeriod);
      if (![1, 7, 30].includes(daysBack)) throw new Error('Choose a valid fetch duration.');
      endDate = TODAY;
      const start = new Date(`${TODAY}T00:00:00Z`);
      start.setUTCDate(start.getUTCDate() - daysBack + 1);
      startDate = start.toISOString().slice(0, 10);
    }
    const result = await window.desktopAPI.runDeviceOperation({
      op: 'fetch-records', deviceId, startDate, endDate,
      adminToken: await deviceAdminToken()
    });
    const device = deviceSettings.devices.find(item => item.id === deviceId);
    const byEmployeeId = new Map(users.filter(user => user.employeeId)
      .map(user => [String(user.employeeId), user.id]));
    const valid = result.records.filter(record => {
      record.uid = byEmployeeId.get(String(record.employeeId));
      return record.uid && /^[\w-]+$/.test(String(record.employeeId))
        && /^\d{4}-\d\d-\d\d$/.test(record.date)
        && /^([01]\d|2[0-3]):[0-5]\d$/.test(record.time);
    });
    const synced = await savePunches(valid.map(record => ({ ...record, site: device.site })));
    from = startDate;
    to = endDate;
    const skipped = result.records.length - valid.length;
    const recordCount = count => `${count} record${count === 1 ? '' : 's'}`;
    deviceMessage = `Fetched ${recordCount(result.records.length)} from ${device.name}; stored ${recordCount(synced)} unique attendance times. The same date range is selected in Reports. ${skipped ? `Skipped ${recordCount(skipped)} with no matching employee or valid data.` : 'All fetched records matched existing employees.'}`;
  },
  async add() {
    const [type, date, a, b, note] = ['#type', '#date', '#a', '#b', '#note'].map(s => $(s).value);
    if (!date || !(a < b)) {
      notify('Choose a date, and an end time after the start.', 'error');
      return;
    }
    await store.collection('entries').add({ uid: me.id, type, date, from: a, to: b, note, createdAt: firebase.firestore.FieldValue.serverTimestamp() });
    notify(`${type === 'situation' ? 'Excuse/permission' : 'Overtime'} saved.`);
  },
  async deleteEntry(el) {
    const entry = db.entries.find(e => e.key === el.dataset.entry);
    if (!entry || entry.uid !== me.id) throw new Error('This entry is no longer available or you do not have permission to delete it.');
    const entryType = entry.type === 'situation' ? 'excuse/permission' : 'overtime';
    if (!await confirmAction(`Delete this ${entryType} entry for ${entry.date}? This cannot be undone.`)) return;
    await store.collection('entries').doc(entry.key).delete();
  },
  async start() {
    const [a, b] = cycleOf(from);
    const closeAt = nextEvaluationDeadline();
    const eligible = staff().filter(employee => employee.manager
      && !evaluationIsOpen(db.evals[evalKey(employee.id, a)]));
    for (let index = 0; index < eligible.length; index += 400) {
      const batch = store.batch();
      eligible.slice(index, index + 400).forEach(employee => batch.set(
        store.collection('evaluations').doc(evalKey(employee.id, a)),
        {
          uid: employee.id,
          managerUid: employee.manager,
          status: 'open',
          startedAt: Date.now(),
          closeAt: firebase.firestore.Timestamp.fromDate(closeAt),
          decisions: {}
        }
      ));
      await batch.commit();
    }
    const count = eligible.length;
    if (!count) throw new Error('No new manager evaluations were created. Reopen a selected evaluation if it was already closed.');
  },
  calculateDeductions() { showDeductions = !showDeductions; },
  async closeEvaluation() {
    const cycleStart = cycleOf(from)[0];
    const open = Object.entries(db.evals).filter(([key, evaluation]) =>
      key.endsWith(`_${cycleStart}`) && evaluationIsOpen(evaluation));
    if (!open.length) throw new Error('There are no open evaluations in this cycle to close.');
    for (let index = 0; index < open.length; index += 400) {
      const batch = store.batch();
      open.slice(index, index + 400).forEach(([key]) => batch.update(
        store.collection('evaluations').doc(key),
        { status: 'closed', closedAt: firebase.firestore.Timestamp.now() }
      ));
      await batch.commit();
    }
  },
  async reopen() {
    const key = evalKey(who, from);
    if (!db.evals[key]) throw new Error('Start a manager evaluation for this cycle before reopening it.');
    await store.collection('evaluations').doc(key).update({
      status: 'open',
      reopenedAt: Date.now(),
      startedAt: Date.now(),
      closeAt: firebase.firestore.Timestamp.fromDate(nextEvaluationDeadline())
    });
  },
  async submit(el) {
    const controls = [...document.querySelectorAll('button[data-eval-choice]')].filter(button => button.dataset.k === el.dataset.k);
    const groups = new Map();
    controls.forEach(button => {
      const groupKey = `${button.dataset.d}_${button.dataset.category}`;
      groups.set(groupKey, [...(groups.get(groupKey) || []), button]);
    });
    if ([...groups.values()].some(group => group.filter(button => button.getAttribute('aria-pressed') === 'true').length !== 1)) {
      throw new Error('Choose approve or reject for every attendance and overtime item before submitting.');
    }
    const decisions = { ...(db.evals[el.dataset.k]?.decisions || {}) };
    controls.filter(button => button.getAttribute('aria-pressed') === 'true').forEach(button => {
      const dateDecision = typeof decisions[button.dataset.d] === 'string'
        ? { attendance: decisions[button.dataset.d], overtime: '' }
        : { ...(decisions[button.dataset.d] || {}) };
      dateDecision[button.dataset.category] = button.dataset.evalChoice;
      decisions[button.dataset.d] = dateDecision;
    });
    await store.collection('evaluations').doc(el.dataset.k).update({
      status: 'submitted',
      submittedAt: Date.now(),
      decisions
    });
  },
  selectEvaluationItems(el) {
    const section = el.closest('.evaluation-employee');
    if (!section) throw new Error('This employee evaluation is no longer available.');
    const selected = el.dataset.selection === 'all';
    section.querySelectorAll('[data-eval-select]').forEach(input => { input.checked = selected; });
  },
  applyEvaluationDecision(el) {
    const evaluationKey = el.dataset.k;
    const section = el.closest('.evaluation-employee');
    const decision = el.dataset.decision;
    if (!evaluationKey || !section || !['approve', 'reject'].includes(decision)) {
      throw new Error('This employee evaluation decision is invalid.');
    }
    const selectedItems = [...section.querySelectorAll('[data-eval-select]:checked')];
    if (!selectedItems.length) throw new Error('Select at least one attendance or overtime item first.');
    selectedItems.forEach(input => {
      const group = input.closest('.approval-actions');
      group.querySelectorAll('[data-eval-choice]').forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.evalChoice === decision));
      });
    });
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
    .filter(p => byId[p.employeeId] && /^[\w-]+$/.test(p.site) && /^\d{4}-\d\d-\d\d$/.test(p.date) && p.date >= RETENTION_START && /^([01]\d|2[0-3]):[0-5]\d$/.test(p.time))
    .map(p => ({ ...p, uid: byId[p.employeeId] }));
  if (!await confirmAction(`${rows.length} rows were found; ${good.length} are valid. Import them?`, 'Import attendance records')) return;
  await savePunches(good);
  await load();
}
const loginMarkup = () => `<form class="card auth-card" id="signin-form">
  <div class="auth-brand" role="img" aria-label="GATEWORX and GateLock logos alternate">
    <img class="auth-logo-first" src="assets/gateworx-logo.png" alt="" aria-hidden="true">
    <img class="auth-logo-second" src="assets/gatelock-logo.png" alt="" aria-hidden="true">
  </div>
  <h1>Welcome back</h1><p>Sign in to view your attendance workspace.</p>
  <div class="field"><label for="user">USERNAME</label><input id="user" placeholder="Username" autocomplete="username"></div>
  <div class="field"><label for="pass">PASSWORD</label><input id="pass" type="password" placeholder="Password" autocomplete="current-password"></div>
  <button id="signin" type="submit">Sign in</button>
</form>`;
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
    if (el.id === 'setpass') {
      await auth.currentUser.updatePassword($('#new').value);
      await store.collection('users').doc(auth.currentUser.uid).update({ mustChangePassword: false });
      await load();
    } else if (el.dataset.summary) {
      openSummary = openSummary === el.dataset.summary ? '' : el.dataset.summary;
      render();
    } else if (el.hasAttribute('data-close-summary')) {
      openSummary = '';
      render();
    } else if (el.dataset.tab) {
      view = el.dataset.tab;
      openSummary = '';
      selectedDays.clear();
      selectionMode = false;
      if (view === 'Email reports' && window.desktopAPI) {
        mailSettings = await window.desktopAPI.getEmailSettings({ adminToken: await deviceAdminToken() });
        emailMessage = '';
      }
      render();
    }
    else if (el.dataset.evalChoice) {
      const group = el.closest('.approval-actions');
      group.querySelectorAll('[data-eval-choice]').forEach(button => {
        button.setAttribute('aria-pressed', String(button === el));
      });
    }
    else if (el.dataset.do) {
      await actions[el.dataset.do](el);
      if (!['logout', 'export', 'template', 'selectEvaluationItems', 'applyEvaluationDecision', 'submitGeofencePunch', 'checkGeofenceLocation'].includes(el.dataset.do)) await load();
    }
  } catch (err) { notify(err.message, 'error'); }
});
document.addEventListener('pointerdown', event => {
  if (me?.role !== 'admin' || view !== 'Reports' || selectionMode || event.button !== 0) return;
  const row = event.target.closest?.('tr.ledger-row[data-date]');
  if (!row || event.target.closest('button, input, select, a')) return;
  clearTimeout(longPressTimer);
  longPressTimer = setTimeout(() => {
    selectionMode = true;
    selectedDays.add(row.dataset.date);
    render();
  }, 650);
});
['pointerup', 'pointercancel', 'pointerleave'].forEach(type =>
  document.addEventListener(type, () => clearTimeout(longPressTimer)));
document.addEventListener('submit', async event => {
  if (!['employee-create-form', 'signin-form'].includes(event.target.id)) return;
  event.preventDefault();
  try {
    if (event.target.id === 'signin-form') {
      await auth.signInWithEmailAndPassword($('#user').value.trim().toLowerCase() + '@attendance.local', $('#pass').value);
    } else {
      await actions.createEmployee();
      await load();
    }
  } catch (err) { notify(err.message, 'error'); }
});
document.addEventListener('change', e => {
  const { id, value, files } = e.target;
  if (e.target.matches('[data-eval-select]')) return;
  if (e.target.matches('.day-select')) {
    if (e.target.checked) selectedDays.add(e.target.dataset.attendanceDate);
    else selectedDays.delete(e.target.dataset.attendanceDate);
    render();
    return;
  }
  if (id === 'file') return importFile(files[0]);
  if (id === 'me') me = person(value); else if (id === 'who') who = value;
  else if (id === 'manager-who') managerWho = value;
  else if (id === 'from') from = value; else if (id === 'to') to = value;
  else if (id === 'email-from') { emailFrom = value; return; }
  else if (id === 'email-to') { emailTo = value; return; }
  else if (id === 'device-period') devicePeriod = value;
  else if (id === 'device-from') deviceStart = value;
  else if (id === 'device-to') deviceEnd = value;
  else if (id === 'fetch-device') selectedDeviceId = value;
  else if (e.target.matches('[data-eval-choice]')) return;
  else return;
  if (id === 'who' || id === 'from' || id === 'to') {
    selectionMode = false;
    selectedDays.clear();
  }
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
  } catch (err) { notify(err.message, 'error'); }
});
