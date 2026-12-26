const assert = require('assert');
const { applyForgotPunchPolicy, applyPenaltyExclusion, calcDay, cycleOf, dedupe, salaryDeductionDays, shiftMonths, toMin } = require('./calc.js');
const day = (t, e = [], d, overtimeDecision) => calcDay('2026-12-24', t.map(toMin), e, [], d, overtimeDecision);
assert.deepStrictEqual(cycleOf('2026-12-25'), ['2026-12-25', '2027-01-24']);
assert.deepStrictEqual(cycleOf('2027-01-24'), ['2026-12-25', '2027-01-24']);
assert.strictEqual(shiftMonths('2026-12-26', -4), '2026-08-26');
assert.strictEqual(shiftMonths('2026-10-31', 4), '2027-02-28');
assert.deepStrictEqual(dedupe(['08:55', '09:10', '17:02', '17:20'].map(toMin)), [toMin('08:55'), toMin('17:20')]);
assert.strictEqual(day(['09:40', '17:00']).delay, 25);
assert.strictEqual(day(['09:15', '17:00']).delay, 0);
assert.strictEqual(day(['09:16', '17:00']).delay, 1);
assert.strictEqual(day(['09:15', '16:30']).delay, 0);
assert.strictEqual(day(['09:15', '16:29']).delay, 1);
assert.strictEqual(day(['09:30', '16:15']).delay, 30);
assert.strictEqual(day(['09:00'], [], 'reject').missed, 0);
assert.strictEqual(calcDay('2026-12-26', [toMin('09:00')], [], [], undefined).forgotPunch, false);
const s = [{ type: 'situation', from: '09:00', to: '10:00' }];
assert.strictEqual(day(['10:00', '17:00'], s).excused, 45);
assert.strictEqual(day(['10:00', '17:00'], s, 'reject').delay, 45);
assert.strictEqual(day([]).missed, 1);
assert.strictEqual(day([], [], 'approve').missed, 0);
assert.strictEqual(day(['09:00', '18:30'], [{ type: 'overtime', from: '17:00', to: '19:00' }]).overtime, 90);
assert.strictEqual(day(['09:00', '18:30'], [{ type: 'overtime', from: '17:00', to: '19:00' }], undefined, 'reject').overtime, 0);
assert.strictEqual(salaryDeductionDays(0), 0);
assert.strictEqual(salaryDeductionDays(1), 0.25);
assert.strictEqual(salaryDeductionDays(15), 0.25);
assert.strictEqual(salaryDeductionDays(16), 0.5);
assert.strictEqual(salaryDeductionDays(30), 0.5);
const forgottenPunches = applyForgotPunchPolicy([
  { date: '2026-12-24', cycleStart: '2026-11-25', forgotPunch: true },
  { date: '2026-12-26', cycleStart: '2026-12-25', forgotPunch: false, missed: 1 },
  { date: '2026-12-28', cycleStart: '2026-12-25', forgotPunch: true },
  { date: '2027-01-04', cycleStart: '2026-12-25', forgotPunch: true, attendanceDecision: 'approve' },
  { date: '2027-01-11', cycleStart: '2026-12-25', forgotPunch: true, excludedPenalty: true },
  { date: '2027-01-18', cycleStart: '2026-12-25', forgotPunch: true }
]);
assert.strictEqual(forgottenPunches[0].forgotPunchAllowance, true);
assert.strictEqual(forgottenPunches[1].forgotPunchOrdinal, 0);
assert.strictEqual(forgottenPunches[2].forgotPunchAllowance, true);
assert.strictEqual(forgottenPunches[2].forgottenPunchDeduction, 0);
assert.strictEqual(forgottenPunches[3].forgottenPunchDeduction, 0);
assert.strictEqual(forgottenPunches[4].forgottenPunchDeduction, 0);
assert.strictEqual(forgottenPunches[4].forgotPunchOrdinal, 0);
assert.strictEqual(forgottenPunches[5].forgottenPunchDeduction, 0.5);
const excludedDay = applyPenaltyExclusion({
  date: '2026-12-27', in: toMin('09:30'), out: toMin('16:00'), delay: 45,
  missed: 0, forgottenPunchDeduction: 0.5, excused: 15, overtime: 30,
  excludedPenalty: true, punches: ['09:30', '16:00']
});
assert.strictEqual(excludedDay.delay, 0);
assert.strictEqual(excludedDay.missed, 0);
assert.strictEqual(excludedDay.forgottenPunchDeduction, 0);
assert.strictEqual(excludedDay.in, toMin('09:30'));
assert.strictEqual(excludedDay.out, toMin('16:00'));
assert.strictEqual(excludedDay.excused, 15);
assert.strictEqual(excludedDay.overtime, 30);
assert.deepStrictEqual(excludedDay.punches, ['09:30', '16:00']);
console.log('All tests passed');
