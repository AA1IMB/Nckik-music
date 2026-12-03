(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.NckikCore = root.NckikCore || {};
  root.NckikCore.solar = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const RAD = Math.PI / 180;
  const MINUTE_MS = 60000;
  const DAY_MS = 86400000;
  const wrap = (value, period) => ((value % period) + period) % period;

  // 时区偏移与 Date.getTimezoneOffset() 同号。先换算到目标日期，再取日序以避开夏令时。
  function sunTimes(lat, lon, date = new Date(), tzOffsetMin = date.getTimezoneOffset()) {
    const local = new Date(date.getTime() - tzOffsetMin * MINUTE_MS);
    if (!Number.isFinite(local.getTime()) || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) {
      return { rise: null, set: null };
    }
    const start = new Date(local.getTime());
    start.setUTCMonth(0, 0);
    start.setUTCHours(0, 0, 0, 0);
    const day = Math.floor((local - start) / DAY_MS);
    const lngHour = lon / 15;
    const sinLat = Math.sin(lat * RAD);
    const cosLat = Math.cos(lat * RAD);

    function eventHour(rise) {
      const t = day + ((rise ? 6 : 18) - lngHour) / 24;
      const anomaly = 0.9856 * t - 3.289;
      const longitude = wrap(anomaly + 1.916 * Math.sin(anomaly * RAD)
        + 0.020 * Math.sin(2 * anomaly * RAD) + 282.634, 360);
      const ascension = wrap(Math.atan(0.91764 * Math.tan(longitude * RAD)) / RAD, 360);
      const quadrant = Math.floor(longitude / 90) - Math.floor(ascension / 90);
      const raHour = (ascension + quadrant * 90) / 15;
      const sinDec = 0.39782 * Math.sin(longitude * RAD);
      const cosDec = Math.cos(Math.asin(sinDec));
      const cosH = (Math.cos(90.833 * RAD) - sinDec * sinLat) / (cosDec * cosLat);
      if (cosH > 1 || cosH < -1) return null;
      const h = Math.acos(cosH) / RAD;
      const meanTime = (rise ? 360 - h : h) / 15 + raHour - 0.06571 * t - 6.622;
      return wrap(meanTime - lngHour - tzOffsetMin / 60, 24);
    }

    return { rise: eventHour(true), set: eventHour(false) };
  }

  function resolveAutoThemeMode(lat, lon, date = new Date(), tzOffsetMin = date.getTimezoneOffset()) {
    const { rise, set } = sunTimes(lat, lon, date, tzOffsetMin);
    if (rise === null || set === null) return 'dark';
    const h = wrap(date.getTime() - tzOffsetMin * MINUTE_MS, DAY_MS) / (60 * MINUTE_MS);
    const daylight = rise <= set ? h >= rise && h < set : h >= rise || h < set;
    return daylight ? 'light' : 'dark';
  }

  function formatSunHour(h) {
    if (!Number.isFinite(h) || h < 0 || h >= 24) return '--:--';
    const minutes = Math.round(h * 60);
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
  }

  return { sunTimes, resolveAutoThemeMode, formatSunHour };
});
