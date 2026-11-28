// Time helpers. Enskede Rackethall is in Stockholm, so "a day" and
// "19:00" always mean Europe/Stockholm local time, whatever the machine's zone.

export const TZ = 'Europe/Stockholm';

const partsFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23', weekday: 'short',
});

const WEEKDAYS = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** Local Stockholm parts of an instant. weekday: 1 = Monday … 7 = Sunday. */
export function localParts(date) {
  const p = Object.fromEntries(partsFmt.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    year: +p.year, month: +p.month, day: +p.day,
    hour: +p.hour, minute: +p.minute, second: +p.second,
    weekday: WEEKDAYS[p.weekday],
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
  };
}

/** Offset of Stockholm from UTC (minutes) at a given instant. */
function offsetMinutes(date) {
  const p = localParts(date);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

/** Instant for a Stockholm wall-clock time, e.g. ('2026-12-01', '19:00'). */
export function stockholmTime(dateStr, timeStr = '00:00') {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d, hh, mm));
  // Two passes handle the DST edges correctly.
  let t = new Date(guess.getTime() - offsetMinutes(guess) * 60000);
  t = new Date(guess.getTime() - offsetMinutes(t) * 60000);
  return t;
}

/** [start, end) of a Stockholm calendar day as Date objects. */
export function stockholmDay(dateStr) {
  const start = stockholmTime(dateStr, '00:00');
  const next = new Date(start.getTime() + 36 * 3600e3); // safely inside next day
  const end = stockholmTime(localParts(next).date, '00:00');
  return { start, end };
}

/** 'YYYY-MM-DD' of today + n days in Stockholm. */
export function stockholmDatePlus(days, from = new Date()) {
  const p = localParts(from);
  const noon = stockholmTime(p.date, '12:00');
  return localParts(new Date(noon.getTime() + days * 86400e3)).date;
}
