const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { initializeApp } = require('firebase-admin/app');
const { FieldValue, getFirestore } = require('firebase-admin/firestore');
const { cairoDateTime, nearestAllowedSite, punchType } = require('./geofence');

initializeApp();
const db = getFirestore();

exports.submitGeofencePunch = onCall({ region: 'us-central1' }, async request => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in before recording a punch.');
  }

  const profileSnapshot = await db.collection('users').doc(request.auth.uid).get();
  const profile = profileSnapshot.data();
  if (!profileSnapshot.exists || !profile
    || !['employee', 'manager'].includes(profile.role)
    || !profile.employeeId) {
    throw new HttpsError('permission-denied', 'This account is not set up for employee attendance punches.');
  }

  let site;
  try {
    site = nearestAllowedSite(
      request.data?.latitude,
      request.data?.longitude,
      request.data?.accuracy
    );
  } catch (error) {
    if (error instanceof RangeError) {
      throw new HttpsError('failed-precondition', error.message);
    }
    throw error;
  }

  const { date, time } = cairoDateTime(new Date());
  const type = punchType(time);
  const reference = db.collection('punches').doc(`${request.auth.uid}_${date}_${time}`);
  const punchData = {
    uid: request.auth.uid,
    employeeId: String(profile.employeeId),
    site: site.name,
    date,
    time,
    punchType: type,
    source: 'geofence',
    locationAccuracyMeters: Math.round(request.data.accuracy),
    distanceFromSiteMeters: Math.round(site.distance),
    recordedAt: FieldValue.serverTimestamp()
  };

  const alreadyRecorded = await db.runTransaction(async transaction => {
    const existing = await transaction.get(reference);
    if (existing.exists) return true;
    transaction.create(reference, punchData);
    return false;
  });

  return {
    alreadyRecorded,
    date,
    time,
    punchType: type,
    site: site.name,
    distanceMeters: Math.round(site.distance),
    accuracyMeters: Math.round(request.data.accuracy)
  };
});
