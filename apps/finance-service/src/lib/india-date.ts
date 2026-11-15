const INDIA_OFFSET_MINUTES = 5 * 60 + 30;

export function indiaCalendarDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function indiaDayBounds(day: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) throw new Error("Date must use YYYY-MM-DD format");
  const [, year, month, date] = match;
  const utcMidnight = Date.UTC(Number(year), Number(month) - 1, Number(date));
  if (new Date(utcMidnight).toISOString().slice(0, 10) !== day) throw new Error("Date is invalid");
  const start = new Date(utcMidnight - INDIA_OFFSET_MINUTES * 60_000);
  return { start, end: new Date(start.getTime() + 24 * 60 * 60_000) };
}

export function paymentDateBoundary(value: string, boundary: "from" | "to") {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(value);
  const { start, end } = indiaDayBounds(value);
  return boundary === "from" ? start : end;
}
