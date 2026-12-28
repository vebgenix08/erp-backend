// Only infer an order for unambiguous level names. Other curricula use a reviewed custom placement.
export function studyLevel(name: string): number | undefined {
  const label = name.trim().toLowerCase().replace(/\s+/g, " ");
  const standard = label.match(/^(?:class|grade|std\.?)\s*(\d{1,2})(?:st|nd|rd|th)?$/);
  if (standard) return Number(standard[1]);
  if (label === "nursery") return -2;
  if (label === "lkg") return -1;
  if (label === "ukg") return 0;
  if (/^(?:1st year|first year|(?:1st|first|i|1)\s*pu(?:c)?|pu(?:c)? (?:1|i))$/.test(label))
    return 11;
  if (/^(?:2nd year|second year|(?:2nd|second|ii|2)\s*pu(?:c)?|pu(?:c)? (?:2|ii))$/.test(label))
    return 12;
  return undefined;
}
export function isNextClass(from: string, to: string) {
  const start = studyLevel(from);
  return start !== undefined && studyLevel(to) === start + 1;
}

export const schoolLevels = [
  "Nursery",
  "LKG",
  "UKG",
  ...Array.from({ length: 12 }, (_, i) => "Class " + (i + 1)),
];
export const puLevels = ["I PUC", "II PUC"];
export function levelChoices(type?: string) {
  return type === "SCHOOL" ? schoolLevels : type === "PU" ? puLevels : undefined;
}
export function levelName(type: string, name: string) {
  const options = levelChoices(type);
  if (!options) return name;
  const level = studyLevel(name);
  if (level === undefined) return;
  if (type === "PU") return [11, 12].includes(level) ? puLevels[level - 11] : undefined;
  if (level < 1)
    return schoolLevels.find((item) => item.toLowerCase() === name.trim().toLowerCase());
  if (!/^(class|grade|std)/i.test(name.trim())) return;
  return schoolLevels.find((item) => item === "Class " + level);
}
