// Only infer an order for unambiguous level names. Other curricula use a reviewed custom placement.
export function studyLevel(name: string): number | undefined {
  const label = name.trim().toLowerCase().replace(/\s+/g, " ");
  const standard = label.match(/^(?:class|grade|std\.?)\s*(\d{1,2})(?:st|nd|rd|th)?$/);
  if (standard) return Number(standard[1]);
  if (label === "nursery") return -2;
  if (label === "lkg") return -1;
  if (label === "ukg") return 0;
  if (/^(?:1st year|first year|(?:1st|first|i|1) pu(?:c)?|pu(?:c)? (?:1|i))$/.test(label))
    return 11;
  if (/^(?:2nd year|second year|(?:2nd|second|ii|2) pu(?:c)?|pu(?:c)? (?:2|ii))$/.test(label))
    return 12;
  return undefined;
}
export function isNextClass(from: string, to: string) {
  const start = studyLevel(from);
  return start !== undefined && studyLevel(to) === start + 1;
}
