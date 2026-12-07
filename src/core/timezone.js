/**
 * timezone.js — 时区查询与本地时间格式化
 *
 * 时区边界来自 IANA tzdata（tz-lookup 离线包），
 * 某时刻的 UTC 偏移与夏令时由浏览器内建 Intl 时区数据库计算（随系统更新）。
 */
import tzlookup from '../../vendor/tz-lookup.mjs';

const fmtCache = new Map();

function formatter(zone) {
  let f = fmtCache.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    fmtCache.set(zone, f);
  }
  return f;
}

/** 经纬度 → IANA 时区名（离线） */
export function zoneFor(lon, lat) {
  try {
    const z = tzlookup(lat, lon);
    return z || 'UTC';
  } catch {
    return 'UTC';
  }
}

/**
 * 某 UTC 时刻在某时区的墙上时间。
 * @returns {{year:number,month:number,day:number,hour:number,minute:number,second:number,offsetMinutes:number,weekday:number}}
 */
export function localParts(ms, zone) {
  const parts = formatter(zone).formatToParts(new Date(ms));
  const pick = (type) => {
    const p = parts.find((x) => x.type === type);
    return p ? Number(p.value) : 0;
  };
  const year = pick('year');
  const month = pick('month');
  const day = pick('day');
  const hour = pick('hour');
  const minute = pick('minute');
  const second = pick('second');
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const offsetMinutes = Math.round((asUtc - Math.round(ms / 1000) * 1000) / 60000);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return { year, month, day, hour, minute, second, offsetMinutes, weekday };
}

/** UTC+08:00 形式的偏移标签 */
export function offsetLabel(offsetMinutes) {
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function weekdayLabel(weekday) {
  return WEEKDAYS[weekday] || '';
}

/** 当地日历日（用于日出日落计算） */
export function localDate(ms, zone) {
  const p = localParts(ms, zone);
  return { year: p.year, month: p.month, day: p.day };
}

/** HH:mm:ss（local） */
export function formatClock(ms, zone, { seconds = false } = {}) {
  const p = localParts(ms, zone);
  const hh = String(p.hour).padStart(2, '0');
  const mm = String(p.minute).padStart(2, '0');
  return seconds ? `${hh}:${mm}:${String(p.second).padStart(2, '0')}` : `${hh}:${mm}`;
}

/** 把「某时区的墙上时间」转换成 UTC 毫秒（用于日期/时间控件回填） */
export function wallToUtc({ year, month, day, hour, minute }, zone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const p = localParts(guess, zone);
  const diff = guess - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return guess + diff;
}

/** 时长（秒）→ 12 小时 34 分 */
export function formatDuration(seconds) {
  if (seconds == null) return '—';
  const total = Math.round(seconds / 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${h} 小时 ${String(m).padStart(2, '0')} 分`;
}

/** 极昼极夜文案 */
export function polarLabel(polar) {
  if (polar === 'midnight-sun') return '极昼（太阳终日不落）';
  if (polar === 'polar-night') return '极夜（太阳终日不升）';
  return '';
}
