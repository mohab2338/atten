const assert = require('node:assert/strict');
const {
  ALLOWED_RADIUS_METERS,
  MAX_ACCURACY_METERS,
  SITES,
  cairoDateTime,
  distanceMeters,
  nearestAllowedSite,
  punchType
} = require('./geofence');

const siteDistance = distanceMeters(
  SITES[0].latitude,
  SITES[0].longitude,
  SITES[1]
);
assert.ok(siteDistance > 240 && siteDistance < 245, `Expected sites about 242 m apart, got ${siteDistance}`);
assert.equal(Math.round(siteDistance - 2 * ALLOWED_RADIUS_METERS), 82);
assert.equal(nearestAllowedSite(SITES[0].latitude, SITES[0].longitude, 5).name, 'Technical');
assert.equal(nearestAllowedSite(SITES[1].latitude, SITES[1].longitude, 5).name, 'Louran');
assert.equal(nearestAllowedSite(SITES[0].latitude, SITES[0].longitude, MAX_ACCURACY_METERS).name, 'Technical');
const boundaryLatitude = SITES[0].latitude
  + ALLOWED_RADIUS_METERS / 6371000 * 180 / Math.PI;
assert.equal(nearestAllowedSite(boundaryLatitude, SITES[0].longitude, 5).name, 'Technical');
assert.throws(() => nearestAllowedSite(
  SITES[0].latitude + (ALLOWED_RADIUS_METERS + 1) / 6371000 * 180 / Math.PI,
  SITES[0].longitude,
  5
), /outside the allowed area/);
assert.throws(() => nearestAllowedSite(SITES[0].latitude, SITES[0].longitude, 51), /GPS accuracy/);
assert.throws(() => nearestAllowedSite(
  (SITES[0].latitude + SITES[1].latitude) / 2,
  (SITES[0].longitude + SITES[1].longitude) / 2,
  5
), /outside the allowed area/);
assert.throws(() => nearestAllowedSite(31.25, 29.98, 5), /outside the allowed area/);
assert.throws(() => nearestAllowedSite(91, 29.97, 5), /valid phone location/);
assert.equal(punchType('12:29'), 'in');
assert.equal(punchType('12:30'), 'out');
assert.equal(punchType('12:31'), 'out');

const cairoDate = cairoDateTime(new Date('2026-12-31T10:30:00.000Z'));
assert.deepEqual(cairoDate, { date: '2026-12-31', time: '12:30' });
console.log('Geofence tests passed');
