const assert = require('assert');
const { allowedRadiusMeters, maxAccuracyMeters, sites, assessLocation, cairoDateTime, distanceMeters, nearestAllowedSite, punchType } = require('./geofence.js');
const { applyForgotPunchPolicy, applyOvertimeOffsets, applyPenaltyExclusion, applyWorkFromHomeAllowance, calcDay, cycleOf, dedupe, salaryDeductionBreakdown, salaryDeductionDays, shiftMonths, toMin } = require('./calc.js');
const siteDistance = distanceMeters(sites[0].latitude, sites[0].longitude, sites[1]);
assert.ok(siteDistance > 240 && siteDistance < 245);
assert.equal(Math.round(siteDistance - 2 * allowedRadiusMeters), 82);
assert.equal(nearestAllowedSite(sites[0].latitude, sites[0].longitude, 5).name, 'Technical');
assert.equal(nearestAllowedSite(sites[1].latitude, sites[1].longitude, 5).name, 'Louran');
assert.equal(nearestAllowedSite(sites[0].latitude, sites[0].longitude, maxAccuracyMeters).name, 'Technical');
assert.equal(assessLocation(sites[0].latitude, sites[0].longitude, 72).accuracyAccepted, false);
assert.equal(assessLocation(sites[0].latitude, sites[0].longitude, 72).withinRadius, true);
assert.equal(assessLocation(sites[0].latitude, sites[0].longitude, 72).canPunch, false);
assert.equal(assessLocation(31.25, 29.98, 5).accuracyAccepted, true);
assert.equal(assessLocation(31.25, 29.98, 5).withinRadius, false);
const boundaryLatitude = sites[0].latitude + allowedRadiusMeters / 6371000 * 180 / Math.PI;
assert.equal(nearestAllowedSite(boundaryLatitude, sites[0].longitude, 5).name, 'Technical');
assert.throws(() => nearestAllowedSite(
  sites[0].latitude + (allowedRadiusMeters + 1) / 6371000 * 180 / Math.PI,
  sites[0].longitude,
  5
), /outside the allowed area/);
assert.throws(() => nearestAllowedSite(sites[0].latitude, sites[0].longitude, 51), /GPS accuracy/);
assert.throws(() => nearestAllowedSite(
  (sites[0].latitude + sites[1].latitude) / 2,
  (sites[0].longitude + sites[1].longitude) / 2,
  5
), /outside the allowed area/);
assert.throws(() => nearestAllowedSite(91, 29.97, 5), /valid phone location/);
assert.equal(punchType('12:29'), 'in');
assert.equal(punchType('12:30'), 'out');
assert.equal(punchType('12:31'), 'out');
assert.deepEqual(cairoDateTime(new Date('2026-12-31T10:30:00.000Z')), { date: '2026-12-31', time: '12:30' });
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
const situation = { type: 'situation', from: '09:15', to: '09:25' };
const overtime = { type: 'overtime', from: '17:00', to: '17:30' };
const offsetDay = applyOvertimeOffsets([day(['09:30', '17:30'], [situation, overtime])])[0];
assert.strictEqual(offsetDay.excused, 10);
assert.strictEqual(offsetDay.overtimeAvailable, 30);
assert.strictEqual(offsetDay.overtime, 5);
assert.strictEqual(offsetDay.delay, 0);
const rejectedSituation = applyOvertimeOffsets([day(['09:30', '17:30'], [situation, overtime], 'reject')])[0];
assert.strictEqual(rejectedSituation.excused, 0);
assert.strictEqual(rejectedSituation.overtime, 15);
assert.strictEqual(rejectedSituation.delay, 0);
const rejectedOvertime = applyOvertimeOffsets([calcDay('2026-12-24', ['09:30', '17:30'].map(toMin),
  [situation, overtime], [], undefined, 'reject')])[0];
assert.strictEqual(rejectedOvertime.excused, 10);
assert.strictEqual(rejectedOvertime.overtime, 0);
assert.strictEqual(rejectedOvertime.delay, 5);
const rejectedBoth = applyOvertimeOffsets([calcDay('2026-12-24', ['09:30', '17:30'].map(toMin),
  [situation, overtime], [], 'reject', 'reject')])[0];
assert.strictEqual(rejectedBoth.excused, 0);
assert.strictEqual(rejectedBoth.overtime, 0);
assert.strictEqual(rejectedBoth.delay, 15);
const s = [{ type: 'situation', from: '09:00', to: '10:00' }];
assert.strictEqual(day(['10:00', '17:00'], s).excused, 45);
assert.strictEqual(day(['10:00', '17:00'], s, 'reject').delay, 45);
assert.strictEqual(day([]).missed, 1);
assert.strictEqual(day([], [], 'approve').missed, 0);
const unusedOvertime = applyOvertimeOffsets([
  day(['09:00', '18:30'], [{ type: 'overtime', from: '17:00', to: '19:00' }])
])[0];
assert.strictEqual(unusedOvertime.overtimeAvailable, 90);
assert.strictEqual(unusedOvertime.overtime, 0);
const cycleOffsets = applyOvertimeOffsets([
  calcDay('2026-12-21', ['09:30', '17:00'].map(toMin), [situation], []),
  calcDay('2026-12-22', ['09:00', '17:10'].map(toMin),
    [{ type: 'overtime', from: '17:00', to: '17:10' }], [])
]);
assert.strictEqual(cycleOffsets[0].delay, 0);
assert.strictEqual(cycleOffsets[0].overtimeOffset, 5);
assert.strictEqual(cycleOffsets[1].overtime, 5);
assert.strictEqual(cycleOffsets[1].overtimeAvailable, 10);
const rejectedCycleOvertime = applyOvertimeOffsets([
  calcDay('2026-12-21', ['09:30', '17:00'].map(toMin), [situation], []),
  calcDay('2026-12-22', ['09:00', '17:10'].map(toMin),
    [{ type: 'overtime', from: '17:00', to: '17:10' }], [], undefined, 'reject')
]);
assert.strictEqual(rejectedCycleOvertime[0].delay, 5);
assert.strictEqual(rejectedCycleOvertime[1].overtime, 0);
const isolatedCycleOffsets = applyOvertimeOffsets([
  calcDay('2027-01-21', ['09:30', '17:00'].map(toMin), [], []),
  calcDay('2027-01-25', ['09:00', '17:30'].map(toMin),
    [{ type: 'overtime', from: '17:00', to: '17:30' }], [])
]);
assert.strictEqual(isolatedCycleOffsets[0].delay, 15);
assert.strictEqual(isolatedCycleOffsets[1].overtime, 0);
const fullDayExcuse = day([], [{ type: 'situation', from: '09:15', to: '16:30' }]);
assert.strictEqual(fullDayExcuse.missed, 0);
assert.strictEqual(fullDayExcuse.excused, 435);
const partialDayExcuse = day([], [{ type: 'situation', from: '09:15', to: '10:00' }]);
assert.strictEqual(partialDayExcuse.missed, 1);
assert.strictEqual(partialDayExcuse.excused, 45);
const overtimeOnMissedDay = applyOvertimeOffsets([calcDay('2026-12-24', [],
  [{ type: 'situation', from: '09:15', to: '10:00' }, overtime], [])])[0];
assert.strictEqual(overtimeOnMissedDay.missed, 1);
assert.strictEqual(overtimeOnMissedDay.overtime, 0);
const rejectedFullDayExcuse = day([], [{ type: 'situation', from: '09:15', to: '16:30' }], 'reject');
assert.strictEqual(rejectedFullDayExcuse.missed, 1);
assert.strictEqual(rejectedFullDayExcuse.excused, 0);
assert.strictEqual(salaryDeductionDays(0), 0);
assert.strictEqual(salaryDeductionDays(1), 0.25);
assert.strictEqual(salaryDeductionDays(15), 0.25);
assert.strictEqual(salaryDeductionDays(16), 0.5);
assert.strictEqual(salaryDeductionDays(30), 0.5);
assert.deepStrictEqual(salaryDeductionBreakdown([
  { delay: 15, missed: 1, forgottenPunchDeduction: 0.5 },
  { delay: 1, missed: 0, forgottenPunchDeduction: 0 }
]), {
  delayMinutes: 16, delayDays: 0.5, forgottenPunchDays: 0.5,
  missedDays: 1, totalDays: 2
});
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
  missed: 1, forgottenPunchDeduction: 0.5, excused: 15, overtime: 30,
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
const wfhRows = applyWorkFromHomeAllowance([
  { date: '2026-12-21', missed: 1 },
  { date: '2026-12-22', missed: 0 },
  { date: '2026-12-23', missed: 1 }
], ['2026-12-21', '2026-12-22']);
assert.strictEqual(wfhRows[0].missed, 0);
assert.strictEqual(wfhRows[0].missedBeforeWorkFromHome, 1);
assert.strictEqual(wfhRows[0].workFromHomeApplied, true);
assert.strictEqual(wfhRows[1].missed, 0);
assert.strictEqual(wfhRows[1].workFromHomeApplied, false);
assert.strictEqual(wfhRows[2].missed, 1);
assert.strictEqual(wfhRows[2].workFromHomeApplied, false);
console.log('All tests passed');
