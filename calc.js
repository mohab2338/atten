// Attendance rules. Penalties accrue from 09:15 through 16:30; normal work hours remain 09:00–17:00.
const START = 540, END = 1020, PENALTY_START = 555, PENALTY_END = 990;
const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const iso = d => d.toISOString().slice(0, 10);
function cycleOf(date) { // 25th to 24th
  const [y, m, d] = date.split('-').map(Number);
  const s = new Date(Date.UTC(y, d >= 25 ? m - 1 : m - 2, 25));
  return [iso(s), iso(new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, 24)))];
}
function shiftMonths(date, amount) {
  const [year, month, day] = date.split('-').map(Number);
  const monthIndex = month - 1 + amount;
  const targetYear = year + Math.floor(monthIndex / 12);
  const targetMonth = ((monthIndex % 12) + 12) % 12;
  const targetDay = Math.min(day, new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate());
  return iso(new Date(Date.UTC(targetYear, targetMonth, targetDay)));
}
function days(from, to) {
  const out = [];
  for (let d = new Date(from); iso(d) <= to; d.setUTCDate(d.getUTCDate() + 1)) out.push(iso(d));
  return out;
}
function dedupe(times) { // groups within 60 min of the first punch
  const groups = [];
  [...times].sort((a, b) => a - b).forEach(t => {
    const g = groups[groups.length - 1];
    g && t - g[0] <= 60 ? g.push(t) : groups.push([t]);
  });
  return groups.map(g => g[0] < 720 ? g[0] : g[g.length - 1]);
}
const overlap = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c));
function salaryDeductionDays(delayMinutes) {
  return Math.ceil(Math.max(0, delayMinutes) / 15) * 0.25;
}
function applyForgotPunchPolicy(rows) {
  const counts = new Map();
  return rows.map(row => {
    const cycleStart = row.cycleStart || cycleOf(row.date)[0];
    if (!row.forgotPunch || row.off || row.excludedPenalty) {
      return { ...row, forgotPunchAllowance: false, forgotPunchOrdinal: 0, forgottenPunchDeduction: 0 };
    }
    const ordinal = (counts.get(cycleStart) || 0) + 1;
    counts.set(cycleStart, ordinal);
    const exempt = ordinal === 1 || row.attendanceDecision === 'approve' || row.excludedPenalty;
    return {
      ...row,
      forgotPunchAllowance: ordinal === 1,
      forgotPunchOrdinal: ordinal,
      forgottenPunchDeduction: exempt ? 0 : 0.5
    };
  });
}
function applyPenaltyExclusion(row) {
  return row.excludedPenalty
    ? { ...row, delay: 0, missed: 0, forgottenPunchDeduction: 0 }
    : row;
}
function calcDay(date, punches, entries, holidays, decision, overtimeDecision) {
  const off = [5, 6].includes(new Date(date).getUTCDay()) || holidays.includes(date);
  const p = dedupe(punches);
  const r = { date, in: p[0], out: p.length > 1 ? p[p.length - 1] : undefined, off,
    delay: 0, excused: 0, missed: 0, overtime: 0, incomplete: false, review: false,
    forgotPunch: p.length === 1 && !off, forgotPunchAllowance: false,
    forgottenPunchDeduction: 0,
    notes: entries.map(e => e.note).filter(Boolean).join('; ') };
  if (r.out !== undefined) entries.filter(e => e.type === 'overtime').forEach(e => {
    const a = Math.max(toMin(e.from), r.in), b = Math.min(toMin(e.to), r.out);
    if (b > a) r.overtime += b - a - (off ? 0 : overlap(a, b, START, END));
  });
  if (overtimeDecision === 'reject') r.overtime = 0;
  if (off) return r;
  let raw = 0, excused = 0;
  if (p.length !== 1) for (let t = PENALTY_START; t < PENALTY_END; t++) {
    if (p.length && t >= r.in && t < r.out) continue;
    raw++;
    if (entries.some(e => e.type === 'situation' && t >= toMin(e.from) && t < toMin(e.to))) excused++;
  }
  const absent = p.length === 0 && excused === 0;
  r.incomplete = p.length === 1;
  r.review = raw > 0 || r.incomplete;
  if (decision === 'approve') r.excused = raw;
  else if (decision === 'reject') {
    if (p.length === 0) r.missed = 1; else r.delay = raw;
  } else if (absent) r.missed = 1;
  else { r.excused = excused; r.delay = raw - excused; }
  return r;
}
if (typeof module !== 'undefined') module.exports = { applyForgotPunchPolicy, applyPenaltyExclusion, calcDay, cycleOf, dedupe, days, salaryDeductionDays, shiftMonths, toMin };
