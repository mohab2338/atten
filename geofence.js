const AttendanceGeofence = (() => {
  const sites = Object.freeze([
    Object.freeze({ name: 'Technical', latitude: 31.244137, longitude: 29.973753 }),
    Object.freeze({ name: 'Louran', latitude: 31.246116, longitude: 29.974803 })
  ]);
  const allowedRadiusMeters = 80;
  const maxAccuracyMeters = 50;

  function distanceMeters(latitude, longitude, site) {
    const radians = degrees => degrees * Math.PI / 180;
    const latitudeDelta = radians(site.latitude - latitude);
    const longitudeDelta = radians(site.longitude - longitude);
    const a = Math.sin(latitudeDelta / 2) ** 2
      + Math.cos(radians(latitude)) * Math.cos(radians(site.latitude))
      * Math.sin(longitudeDelta / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function assessLocation(latitude, longitude, accuracy) {
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
      || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      throw new RangeError('A valid phone location is required. Please try again.');
    }
    if (!Number.isFinite(accuracy) || accuracy < 0) {
      throw new RangeError('The phone did not return a valid GPS accuracy reading. Please try again.');
    }
    const nearest = sites.map(site => ({ ...site, distance: distanceMeters(latitude, longitude, site) }))
      .sort((left, right) => left.distance - right.distance)[0];
    return {
      ...nearest,
      accuracy,
      accuracyAccepted: accuracy <= maxAccuracyMeters,
      withinRadius: nearest.distance <= allowedRadiusMeters,
      canPunch: accuracy <= maxAccuracyMeters && nearest.distance <= allowedRadiusMeters
    };
  }

  function nearestAllowedSite(latitude, longitude, accuracy) {
    const nearest = assessLocation(latitude, longitude, accuracy);
    if (!nearest.accuracyAccepted) {
      throw new RangeError(`GPS accuracy must be ${maxAccuracyMeters} m or better. Your current reading is about ${Math.round(nearest.accuracy)} m. Move to a place with a clearer view of the sky and try again.`);
    }
    if (!nearest.withinRadius) {
      throw new RangeError(`You are outside the allowed area. The nearest site is ${nearest.name}, about ${Math.round(nearest.distance)} m away; move within ${allowedRadiusMeters} m and try again.`);
    }
    return nearest;
  }

  function cairoDateTime(date) {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return {
      date: `${values.year}-${values.month}-${values.day}`,
      time: `${values.hour}:${values.minute}`
    };
  }

  const punchType = time => time < '12:30' ? 'in' : 'out';
  return Object.freeze({
    allowedRadiusMeters,
    assessLocation,
    cairoDateTime,
    distanceMeters,
    maxAccuracyMeters,
    nearestAllowedSite,
    punchType,
    sites
  });
})();

if (typeof module !== 'undefined' && module.exports) module.exports = AttendanceGeofence;
