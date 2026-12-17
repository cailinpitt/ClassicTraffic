'use strict';

// US travel-heavy windows, computed from local calendar dates (no timezone math:
// a "date" here is the year/month/day the given Date shows in the server's zone).

const DAY_MS = 24 * 60 * 60 * 1000;

// Calendar days are handled as UTC-midnight timestamps so DST never shifts them.
const day = (y, m, d) => Date.UTC(y, m - 1, d);
const weekday = ts => new Date(ts).getUTCDay(); // 0 = Sunday

/** The nth (1-based) given weekday of a month, or the last one with n = -1. */
function nthWeekday(year, month, wd, n) {
  if (n > 0) {
    const first = day(year, month, 1);
    return first + (((wd - weekday(first) + 7) % 7) + (n - 1) * 7) * DAY_MS;
  }
  const last = day(year, month + 1, 0); // day 0 of next month = last day of this one
  return last - ((weekday(last) - wd + 7) % 7) * DAY_MS;
}

/** The windows that could touch a year, each as { key, name, phrase, start, end } (inclusive UTC-midnight days). */
function windowsForYear(year) {
  const thanksgiving = nthWeekday(year, 11, 4, 4); // 4th Thursday
  const memorial = nthWeekday(year, 5, 1, -1);
  const labor = nthWeekday(year, 9, 1, 1);

  // July 4: the day around it, stretched to cover a whole adjoining weekend
  let julyStart = day(year, 7, 3);
  let julyEnd = day(year, 7, 5);
  const touchesWeekend = [0, 1, 2].some(i => [0, 6].includes(weekday(julyStart + i * DAY_MS)));
  if (touchesWeekend) {
    // Extend start back to the Saturday before and end forward to the Sunday after, when they're adjacent
    if (weekday(julyStart) === 0) julyStart -= DAY_MS; // Sunday start -> Saturday
    if (weekday(julyEnd) === 6) julyEnd += DAY_MS; // Saturday end -> Sunday
    if (weekday(julyStart) === 1) julyStart -= 2 * DAY_MS; // Monday start -> Saturday
    if (weekday(julyEnd) === 5) julyEnd += 2 * DAY_MS; // Friday end -> Sunday
  }

  return [
    { key: 'newyears-early', name: "New Year's", phrase: "🎆 New Year's travel", start: day(year, 1, 1), end: day(year, 1, 2) },
    { key: 'memorial', name: 'Memorial Day weekend', phrase: '🇺🇸 Memorial Day weekend travel', start: memorial - 3 * DAY_MS, end: memorial },
    { key: 'july4', name: 'Fourth of July weekend', phrase: '🎆 Fourth of July weekend travel', start: julyStart, end: julyEnd },
    { key: 'labor', name: 'Labor Day weekend', phrase: '🇺🇸 Labor Day weekend travel', start: labor - 3 * DAY_MS, end: labor },
    { key: 'thanksgiving', name: 'Thanksgiving', phrase: '🦃 Thanksgiving travel', start: thanksgiving - DAY_MS, end: thanksgiving + 3 * DAY_MS },
    { key: 'christmas', name: 'Christmas', phrase: '🎄 Christmas travel', start: day(year, 12, 22), end: day(year, 12, 27) },
    { key: 'newyears', name: "New Year's", phrase: "🎆 New Year's travel", start: day(year, 12, 29), end: day(year, 12, 31) },
  ];
}

/**
 * Is this date inside a US holiday travel window?
 * @param {Date} [date]
 * @returns {{key: string, name: string, phrase: string}|null}
 */
function holidayWindow(date = new Date()) {
  const ts = day(date.getFullYear(), date.getMonth() + 1, date.getDate());
  for (const w of windowsForYear(date.getFullYear())) {
    if (ts >= w.start && ts <= w.end) {
      return { key: w.key.replace('-early', ''), name: w.name, phrase: w.phrase };
    }
  }
  return null;
}

module.exports = { holidayWindow, windowsForYear, nthWeekday };
