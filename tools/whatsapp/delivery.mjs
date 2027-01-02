import { Buffer } from "node:buffer";
// Only a grant for this exact tenant and this activation can authorise delivery.
export function hasGrant(link, records) {
  if (!link?.tenantId || !link.grantVersion) return false;
  const rows = records.filter((row) => row.tenantId === link.tenantId);
  const grant = rows.find((row) => row.featureCode === "WHATSAPP");
  return (
    grant?.status === "ENABLED" &&
    grant.updatedAt instanceof Date &&
    grant.updatedAt.toISOString() === link.grantVersion &&
    !rows.some((row) => row.featureCode === "COMMUNICATIONS" && row.status === "DISABLED")
  );
}

export async function deliver(job, link, socket, onSubmitted) {
  if (
    !link ||
    link.enabled !== true ||
    link.tenantId !== job.tenantId ||
    link.state !== "CONNECTED" ||
    link.generation !== job.generation ||
    (job.automatic && !automaticAllowed(job, link)) ||
    !socket ||
    job.expiresAt <= new Date()
  )
    return "CANCELLED";
  const { phone, message, pdf } = job.payload;
  if (!/^[1-9]\d{7,14}$/.test(phone) || !message) return "FAILED";
  if (job.kind === "RECEIPT" && !pdf?.base64?.startsWith("JVBER")) return "FAILED";
  const content = pdf
    ? {
        caption: message,
        document: Buffer.from(pdf.base64, "base64"),
        fileName: pdf.fileName,
        mimetype: "application/pdf",
      }
    : { text: message };
  try {
    const result = await socket.sendMessage(phone + "@s.whatsapp.net", content);
    if (!result?.key?.id) return "UNKNOWN";
    await onSubmitted?.(result.key.id);
    return "SUBMITTED";
  } catch {
    return "UNKNOWN";
  }
}

function automaticAllowed(job, link) {
  const enabledAt =
    job.kind === "RECEIPT"
      ? link.receiptsSince
      : job.kind === "ABSENCE"
        ? link.absencesSince
        : undefined;
  return enabledAt instanceof Date && enabledAt <= job.createdAt;
}

// Recheck after queueing: corrections and changes of guardian can occur during throttling.
export async function stillAbsent(job, link, academics) {
  const scope = job.scope;
  if (job.kind !== "ABSENCE" || !job.automatic) return true;
  if (
    !scope?.sessionId ||
    !scope.absentStudentId ||
    !scope.academicYearId ||
    !scope.campusId ||
    !scope.day ||
    (link.policyVersion ?? 0) !== (scope.policyVersion ?? 0)
  )
    return false;
  const studentId = scope.absentStudentId;
  const tenantId = job.tenantId;
  const common = { tenantId, campusId: scope.campusId, academicYearId: scope.academicYearId };
  const [student, enrolled, session] = await Promise.all([
    academics
      .collection("academics_students")
      .findOne(
        { tenantId, id: studentId, status: "ACTIVE" },
        { projection: { "guardian.phone": 1 } },
      ),
    academics
      .collection("academics_enrollments")
      .findOne({ ...common, studentId, status: "ACTIVE" }, { projection: { _id: 1 } }),
    academics.collection("attendance_sessions").findOne(
      {
        ...common,
        _id: scope.sessionId,
        date: scope.day,
        status: "SUBMITTED",
        students: {
          $elemMatch: { studentId, status: scope.correctionVersion ? "PRESENT" : "ABSENT" },
        },
      },
      { projection: { _id: 1 } },
    ),
  ]);
  const phone = String(student?.guardian?.phone ?? "")
    .replace(/[ ()-]/g, "")
    .replace(/^\+/, "");
  return Boolean(
    enrolled &&
      session &&
      phone &&
      job.payload?.phone === (phone.length === 10 ? "91" + phone : phone),
  );
}
