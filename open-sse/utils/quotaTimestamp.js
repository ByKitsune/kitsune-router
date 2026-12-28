// Quota timestamps must be complete, explicit-zone instants. Round a
// fractional millisecond up so the next request cannot precede the reset.
export function parseQuotaTimestamp(value) {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, fraction, zone] = match;
  const y = Number(year), m = Number(month), d = Number(day);
  if (y < 1 || m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate() ||
      Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59 ||
      (zone !== "Z" && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59))) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  return parsed + (fraction?.length > 3 && /[1-9]/.test(fraction.slice(3)) ? 1 : 0);
}

// RFC 9110 HTTP-date, including the two obsolete forms recipients still
// accept. Date.parse treats asctime as local time and rolls invalid days
// into the next month. Neither is suitable for a retry deadline.
const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
export function parseHttpDate(text, now) {
  let fields = /^(sun|mon|tue|wed|thu|fri|sat), (\d{2}) ([a-z]{3}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/i.exec(text);
  if (!fields) {
    fields = /^(sunday|monday|tuesday|wednesday|thursday|friday|saturday), (\d{2})-([a-z]{3})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/i.exec(text);
    if (fields) {
      const year = new Date(now).getUTCFullYear();
      const fullYear = Math.floor(year / 100) * 100 + Number(fields[4]);
      fields[4] = fullYear > year + 50 ? fullYear - 100 : fullYear;
    } else {
      const asctime = /^(sun|mon|tue|wed|thu|fri|sat) ([a-z]{3}) ( \d|\d{2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/i.exec(text);
      if (!asctime) return null;
      const [, weekday, month, day, hour, minute, second, year] = asctime;
      fields = [null, weekday, day, month, year, hour, minute, second];
    }
  }
  const [, weekday, day, month, year, hour, minute, second] = fields;
  const index = months.indexOf(month.toLowerCase());
  if (index === -1 || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  const date = new Date(Date.UTC(Number(year), index, Number(day), Number(hour), Number(minute), Number(second)));
  if (date.getUTCDate() !== Number(day) || weekdays[date.getUTCDay()] !== weekday.slice(0, 3).toLowerCase()) return null;
  return date.getTime();
}
