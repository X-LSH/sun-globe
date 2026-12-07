/**
 * astro.js — 太阳位置与日出日落计算
 *
 * 算法：NOAA Global Monitoring Laboratory "Solar Calculator"（calcdetails.html）
 *   太阳赤纬、均时差按该文档逐项实现；日出日落用「几何高度角步进 + 二分求根」求解，
 *   比 NOAA 表格里的固定点迭代更稳（极区不收敛的问题）。
 * 精度：与 NOAA / USNO 参考值差异通常 < 1 分钟（不含海拔、地形遮挡、异常折射）。
 *
 * 约定：
 *   - 时间一律用 UTC 毫秒时间戳；时区只在 UI 层处理。
 *   - 经度东正西负，纬度北正南负。
 *   - 「日期」在日出日落语境下指某地的**当地日历日**，由 {year, month, day} 给出。
 */

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
const MS_PER_DAY = 86400000;
const UNIX_EPOCH_JD = 2440587.5;

/** 太阳中心高度角阈值（度）。official = 视日出日落（34′ 折射 + 16′ 太阳半径）。 */
export const ZENITH = Object.freeze({
  official: 90.833,
  civil: 96,
  nautical: 102,
  astronomical: 108,
});

export function mod360(x) {
  const r = x % 360;
  return r < 0 ? r + 360 : r;
}

/** 归一化到 (-180, 180] */
export function norm180(x) {
  let r = mod360(x);
  if (r > 180) r -= 360;
  return r;
}

export function julianDay(ms) {
  return ms / MS_PER_DAY + UNIX_EPOCH_JD;
}

export function msFromJulianDay(jd) {
  return (jd - UNIX_EPOCH_JD) * MS_PER_DAY;
}

/** 儒略日 → 儒略世纪数（J2000.0 起算） */
export function julianCentury(jd) {
  return (jd - 2451545.0) / 36525;
}

/**
 * 太阳视位置。
 * @returns {{declination:number, eqTime:number, apparentLongitude:number, obliquity:number}}
 *   declination 赤纬（度）；eqTime 均时差（分钟，真太阳时 − 平太阳时）
 */
export function solarPosition(jd) {
  const T = julianCentury(jd);

  const L0 = mod360(280.46646 + T * (36000.76983 + T * 0.0003032)); // 几何平黄经
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T); // 平近点角
  const e = 0.016708634 - T * (0.000042037 + T * 0.0000001267 * T); // 轨道离心率
  const C =
    Math.sin(M * D2R) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(2 * M * D2R) * (0.019993 - 0.000101 * T) +
    Math.sin(3 * M * D2R) * 0.000289; // 中心差

  const trueLongitude = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const apparentLongitude = trueLongitude - 0.00569 - 0.00478 * Math.sin(omega * D2R);

  const obliquity0 =
    23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const obliquity = obliquity0 + 0.00256 * Math.cos(omega * D2R);

  const declination =
    Math.asin(Math.sin(obliquity * D2R) * Math.sin(apparentLongitude * D2R)) * R2D;

  const y = Math.tan((obliquity * D2R) / 2) ** 2;
  const eqTime =
    4 *
    R2D *
    (y * Math.sin(2 * L0 * D2R) -
      2 * e * Math.sin(M * D2R) +
      4 * e * y * Math.sin(M * D2R) * Math.cos(2 * L0 * D2R) -
      0.5 * y * y * Math.sin(4 * L0 * D2R) -
      1.25 * e * e * Math.sin(2 * M * D2R));

  return { declination, eqTime, apparentLongitude, obliquity };
}

function utcHoursOf(ms) {
  return (((ms % MS_PER_DAY) + MS_PER_DAY) % MS_PER_DAY) / 3600000;
}

/** 太阳直射点（subsolar point）。 */
export function subsolarPoint(ms) {
  const { declination, eqTime } = solarPosition(julianDay(ms));
  const lon = norm180(15 * (12 - utcHoursOf(ms) - eqTime / 60));
  return { lat: declination, lon, declination, eqTime };
}

/** 真太阳时角（度，正午为 0，下午为正）。归一化到 (−180, 180]，
 *  否则日出时刻可能落在「前一个 UTC 日」而得到 247° 这种等价但符号错误的值。 */
export function hourAngle(ms, lon) {
  const { eqTime } = solarPosition(julianDay(ms));
  return norm180(15 * (utcHoursOf(ms) + lon / 15 + eqTime / 60 - 12));
}

/** **几何**高度角（度，不含大气折射） */
export function elevationGeometric(ms, lat, lon) {
  const { declination } = solarPosition(julianDay(ms));
  const H = hourAngle(ms, lon) * D2R;
  const phi = lat * D2R;
  const dec = declination * D2R;
  const cosZenith = Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H);
  return 90 - Math.acos(Math.min(1, Math.max(-1, cosZenith))) * R2D;
}

/** NOAA 大气折射修正（度），输入视高度角 */
export function refraction(elevationDeg) {
  if (elevationDeg > 85) return 0;
  const te = Math.tan(elevationDeg * D2R);
  if (elevationDeg > 5) return (58.1 / te - 0.07 / te ** 3 + 0.000086 / te ** 5) / 3600;
  if (elevationDeg > -0.575) {
    return (
      (1735 +
        elevationDeg *
          (-518.2 + elevationDeg * (103.4 + elevationDeg * (-12.79 + elevationDeg * 0.711)))) /
      3600
    );
  }
  return -20.772 / te / 3600;
}

/** 视高度角（含折射） */
export function solarElevation(ms, lat, lon) {
  const e = elevationGeometric(ms, lat, lon);
  return e + refraction(e);
}

/** 太阳方位角（度，正北 0，顺时针东增） */
export function solarAzimuth(ms, lat, lon) {
  const { declination } = solarPosition(julianDay(ms));
  const H = hourAngle(ms, lon) * D2R;
  const phi = lat * D2R;
  const dec = declination * D2R;
  const cosZenith = Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H);
  const zenith = Math.acos(Math.min(1, Math.max(-1, cosZenith)));
  const sinZ = Math.sin(zenith);
  if (Math.abs(sinZ) < 1e-9 || Math.abs(Math.cos(phi)) < 1e-9) return 180;
  const cosAz = (Math.sin(dec) - Math.sin(phi) * Math.cos(zenith)) / (Math.cos(phi) * sinZ);
  let az = Math.acos(Math.min(1, Math.max(-1, cosAz))) * R2D;
  if (H > 0) az = 360 - az;
  return az;
}

/**
 * 在 [jd0-12h, jd0+36h] 窗口内找出目标高度角的全部穿越时刻，再按正午前后取对应事件。
 * @returns {number|null} UTC 毫秒；极昼/极夜返回 null
 */
function solveEvent(jd0, lat, lon, zenithDeg, rising) {
  const target = -(zenithDeg - 90);
  const noonMs = msFromJulianDay(jd0 + (720 - 4 * lon - solarPosition(jd0 + 0.5).eqTime) / 1440);
  const startMs = noonMs - 36 * 3600000;
  const endMs = noonMs + 36 * 3600000;
  const step = 20 * 60000; // 20 分钟

  const crossings = [];
  let prevT = startMs;
  let prevV = elevationGeometric(startMs, lat, lon) - target;
  for (let t = startMs + step; t <= endMs; t += step) {
    const v = elevationGeometric(t, lat, lon) - target;
    if (prevV === 0) {
      crossings.push(prevT);
    } else if ((prevV < 0) !== (v < 0)) {
      let lo = prevT;
      let hi = t;
      let flo = prevV;
      for (let i = 0; i < 40; i += 1) {
        const mid = (lo + hi) / 2;
        const fm = elevationGeometric(mid, lat, lon) - target;
        if ((fm < 0) === (flo < 0)) {
          lo = mid;
          flo = fm;
        } else {
          hi = mid;
        }
      }
      crossings.push((lo + hi) / 2);
    }
    prevT = t;
    prevV = v;
  }

  if (rising) {
    const before = crossings.filter((c) => c < noonMs);
    return before.length ? before[before.length - 1] : null;
  }
  const after = crossings.filter((c) => c > noonMs);
  return after.length ? after[0] : null;
}

/** 由 {year, month, day} 得到该日 00:00 UTC 的儒略日 */
export function jdFromCalendarDate(year, month, day) {
  return julianDay(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
}

/**
 * 某地某**当地日历日**的全部太阳事件。
 * @param {{year:number, month:number, day:number}} date
 */
export function sunTimes(date, lat, lon) {
  const jd0 = jdFromCalendarDate(date.year, date.month, date.day);
  const { declination, eqTime } = solarPosition(jd0 + 0.5);
  const solarNoon = msFromJulianDay(jd0 + (720 - 4 * lon - eqTime) / 1440);

  const rise = solveEvent(jd0, lat, lon, ZENITH.official, true);
  const set = solveEvent(jd0, lat, lon, ZENITH.official, false);

  let polar = null;
  if (rise === null || set === null) {
    polar = elevationGeometric(solarNoon, lat, lon) > 0 ? "midnight-sun" : "polar-night";
  }

  let dayLength = null;
  if (rise !== null && set !== null) {
    dayLength = (set - rise) / 1000;
    if (dayLength < 0) dayLength += 86400;
  }

  return {
    sunrise: rise,
    sunset: set,
    solarNoon,
    dayLength,
    civilDawn: solveEvent(jd0, lat, lon, ZENITH.civil, true),
    civilDusk: solveEvent(jd0, lat, lon, ZENITH.civil, false),
    nauticalDawn: solveEvent(jd0, lat, lon, ZENITH.nautical, true),
    nauticalDusk: solveEvent(jd0, lat, lon, ZENITH.nautical, false),
    astroDawn: solveEvent(jd0, lat, lon, ZENITH.astronomical, true),
    astroDusk: solveEvent(jd0, lat, lon, ZENITH.astronomical, false),
    polar,
    declination,
    eqTime,
  };
}

/**
 * 晨昏线采样（自检 / 图例用；渲染在着色器内解析求值）。
 * 时角 H 处晨昏线纬度：tanφ = −cosH / tanδ
 */
export function terminatorPoints(ms, samples = 180) {
  const { lat: decLat, lon: subLon } = subsolarPoint(ms);
  const dec = decLat * D2R;
  const pts = [];
  for (let i = 0; i < samples; i += 1) {
    const H = -180 + (360 * i) / samples;
    const lat = Math.atan(-Math.cos(H * D2R) / Math.tan(dec)) * R2D;
    pts.push({ lat, lon: norm180(subLon + H), hourAngle: H, dec });
  }
  return pts;
}
