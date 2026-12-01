const institutionTimeZone = "Asia/Kolkata";

export function institutionDate(value: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: institutionTimeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const fields = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}
