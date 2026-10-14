const firstText = (...values) => {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
};

export function legacyPaymentMetadata(sourcePayment, targetPayment = {}) {
  const reference = firstText(sourcePayment.referenceNumber, sourcePayment.reference);
  const note = firstText(sourcePayment.remarks, sourcePayment.note);
  const update = {};
  if (reference && !firstText(targetPayment.reference)) update.reference = reference;
  if (note && !firstText(targetPayment.note)) update.note = note;
  return update;
}

export function missingMetadataFilter(update) {
  const clauses = Object.keys(update).map((field) => ({
    $or: [{ [field]: { $exists: false } }, { [field]: null }, { [field]: "" }],
  }));
  return clauses.length ? { $and: clauses } : {};
}
