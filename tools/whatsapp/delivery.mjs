import { Buffer } from "node:buffer";
export async function deliver(job, link, socket) {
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
    return result?.key?.id ? "SUBMITTED" : "UNKNOWN";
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
