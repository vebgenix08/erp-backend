import type { PaymentRecord, ReceiptView } from "./payments.model";
import type { ReceiptTemplateRecord } from "../receipt-template/receipt-template.model";
import { receiptCredit } from "./receipt-credit";
import type { FeeOrderRecord } from "../fee-orders/fee-orders.model";
import { feeStructureLabel } from "../fee-orders/fee-orders.mapper";
import type { ReceiptBranding } from "./receipt-branding.repository";
import {
  gatewayTransactionId as getGatewayTransactionId,
  officePaymentReference,
  paymentBankOrUpi,
  paymentReceivedBy,
} from "./gateway-payment-display";
export function toPaymentView(record: PaymentRecord) {
  return {
    ...record,
    reversedMinor: record.reversedMinor ?? 0,
    allocations: record.allocations.map((item) => ({
      ...item,
      chargeAllocations: (item.chargeAllocations ?? []).map((charge) => ({
        ...charge,
      })),
    })),
    paidAt: record.paidAt.toISOString(),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
const money = (value: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(value / 100);
const smallNumbers = [
  "Zero",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
];
const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
function underThousand(value: number): string {
  const parts: string[] = [];
  if (value >= 100) {
    parts.push(`${smallNumbers[Math.floor(value / 100)]} Hundred`);
    value %= 100;
  }
  if (value >= 20) {
    parts.push(tens[Math.floor(value / 10)] ?? "");
    value %= 10;
  }
  if (value > 0) parts.push(smallNumbers[value] ?? "");
  return parts.filter(Boolean).join(" ");
}
function amountInWords(minor: number): string {
  let value = Math.floor(minor / 100);
  if (!value) return "Zero Rupees Only";
  const parts: string[] = [];
  const units: Array<[number, string]> = [
    [10_000_000, "Crore"],
    [100_000, "Lakh"],
    [1_000, "Thousand"],
  ];
  for (const [unit, label] of units) {
    if (value >= unit) {
      const count = Math.floor(value / unit);
      parts.push(`${underThousand(count)} ${label}`);
      value %= unit;
    }
  }
  if (value) parts.push(underThousand(value));
  return `${parts.join(" ")} Rupees Only`;
}
const displayDate = (value: Date) =>
  new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeZone: "Asia/Kolkata",
  }).format(value);
export function toReceiptView(
  record: PaymentRecord,
  template: ReceiptTemplateRecord,
  orders: FeeOrderRecord[] = [],
  branding: ReceiptBranding,
): ReceiptView {
  const isGatewayPayment = record.method === "ONLINE";
  const gatewayId = getGatewayTransactionId(record);
  const officeReference = officePaymentReference(record);
  const receivedBy = paymentReceivedBy(record, branding.collectedByName);
  const channelLabel = paymentBankOrUpi(record);
  const allocatedByCharge = new Map(
    record.allocations.flatMap((allocation) =>
      (allocation.chargeAllocations ?? []).map(
        (charge) => [charge.chargeId, charge.amountMinor] as const,
      ),
    ),
  );
  const feeItems = orders.flatMap((order) =>
    order.charges.map((charge, index) => {
      const paidNow = allocatedByCharge.get(charge.id) ?? 0;
      return {
        slNo: index + 1,
        feeHead: charge.label,
        feeOrderNo: order.orderNumber,
        totalAmount: charge.amountMinor / 100,
        previousPaid: (Math.max(0, charge.paidMinor - paidNow) + (charge.creditMinor ?? 0)) / 100,
        paidNow: paidNow / 100,
        balance:
          order.closureReason === "CAMPUS_TRANSFER" && order.status === "CLOSED"
            ? 0
            : charge.balanceMinor / 100,
      };
    }),
  );
  const totalOrderAmount = orders.reduce((sum, order) => sum + order.totalMinor, 0);
  const credit = receiptCredit(orders, money);
  const receiptNote = [credit.note, record.note].filter(Boolean).join(" ");
  const totalPaidBefore = Math.max(0, credit.paidToDate - record.amountMinor);
  const totalBalance = orders.reduce((sum, order) => sum + order.balanceMinor, 0);
  const toDataUrl = () => {
    if (!branding.logoBytes || !template.showInstitutionLogo) return "";
    const mime = branding.logoContentType?.includes("png") ? "image/png" : "image/jpeg";
    let binary = "";
    for (let offset = 0; offset < branding.logoBytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...branding.logoBytes.subarray(offset, offset + 0x8000));
    }
    return `data:${mime};base64,${btoa(binary)}`;
  };
  const templateData = {
    institution: {
      trust: "",
      name: branding.institutionName,
      campusName: branding.campusName,
      address: template.showInstitutionAddress ? (branding.address ?? "") : "",
      phone: template.showInstitutionAddress ? (branding.contactPhone ?? "") : "",
      email: template.showInstitutionAddress ? (branding.contactEmail ?? "") : "",
      website: "",
      affiliation: branding.academicUnitResolved
        ? (branding.affiliationLine ?? "")
        : (template.headerText ?? ""),
      logoUrl: toDataUrl(),
    },
    receipt: {
      titleBanner: template.title,
      number: record.receiptNumber,
      date: displayDate(record.paidAt),
      mode: template.showPaymentMethod ? record.method.replaceAll("_", " ") : "Hidden",
      reference: template.showPaymentReference ? (officeReference ?? "-") : "Hidden",
      collectedBy: receivedBy,
    },
    student: {
      name: record.studentName,
      admissionNumber: branding.admissionNumber ?? "",
      dateOfBirth: branding.dateOfBirth
        ? new Date(branding.dateOfBirth).toLocaleDateString("en-IN", {
            day: "2-digit",
            month: "short",
            year: "numeric",
            timeZone: "Asia/Kolkata",
          })
        : "-",
      registrationNumber: "",
      className: branding.className ?? "-",
      sectionName: branding.sectionName ?? "-",
      academicYear: branding.academicYearName,
      campusName: branding.campusName,
    },
    payment: {
      bankOrUpi: channelLabel,
      receivedBy,
      reference: template.showPaymentReference ? (officeReference ?? "-") : "Hidden",
      gatewayTransactionId: template.showPaymentReference && gatewayId ? gatewayId : "-",
      referenceLabel: isGatewayPayment ? "Payment Gateway Transaction ID" : "Reference / UTR",
      note: receiptNote || "-",
    },
    feeItems,
    summary: {
      totalOrderAmount: totalOrderAmount / 100,
      totalPaidBefore: totalPaidBefore / 100,
      paidNow: record.amountMinor / 100,
      balanceAmount: totalBalance / 100,
      amountInWords: amountInWords(record.amountMinor),
    },
    footerNote: template.footerText ?? "Computer-generated receipt",
    signatureLabel: template.signatureLabel,
    accentColor: template.accentColor,
  };
  // Resolve generated labels from the current order without rewriting any payment.
  const allocations = record.allocations.map((item) => {
    const order = orders.find((row) => row.id === item.feeOrderId);
    if (
      !order ||
      order.sourceType !== "ANNUAL" ||
      !(item.label === order.orderNumber || item.label.startsWith(`${order.orderNumber} · `))
    )
      return { ...item };
    return { ...item, label: `${order.orderNumber} · ${feeStructureLabel(order)}` };
  });
  const particulars = allocations.flatMap((allocation) => [
    { label: allocation.label, amountMinor: allocation.amountMinor },
    ...allocation.chargeAllocations.map((charge) => ({
      label: `  ${charge.label}`,
      amountMinor: charge.amountMinor,
    })),
  ]);
  const lines = particulars
    .map(
      (item) =>
        `<tr><td>${escapeHtml(item.label)}</td><td class="amount">${escapeHtml(money(item.amountMinor))}</td></tr>`,
    )
    .join("");
  const paidToDateMinor = credit.paidToDate || record.amountMinor;
  const balanceMinor = orders.reduce((sum, order) => sum + order.balanceMinor, 0);
  const methodLabel = record.method.replaceAll("_", " ");
  const reference = template.showPaymentReference ? escapeHtml(officeReference ?? "—") : "Hidden";
  const escapedGatewayId =
    template.showPaymentReference && gatewayId ? escapeHtml(gatewayId) : "Hidden";
  const method = template.showPaymentMethod ? escapeHtml(methodLabel) : "Hidden";
  const bankOrUpi = escapeHtml(channelLabel);
  const note = receiptNote ? `<p><strong>Note:</strong> ${escapeHtml(receiptNote)}</p>` : "";
  const institutionName = escapeHtml(branding.institutionName);
  const affiliationLine = branding.academicUnitResolved
    ? branding.affiliationLine
    : (template.headerText ?? "");
  const affiliation = affiliationLine ? `<p>${escapeHtml(affiliationLine)}</p>` : "";
  const institutionAddress = template.showInstitutionAddress
    ? escapeHtml(
        [branding.address, branding.contactPhone, branding.contactEmail]
          .filter(Boolean)
          .join(" · "),
      )
    : "";
  const watermark = template.showInstitutionLogo
    ? `<div class="watermark">${escapeHtml(branding.shortName ?? branding.institutionName)}</div>`
    : "";
  const paperSize = template.paperSize === "THERMAL_80MM" ? "80mm auto" : template.paperSize;
  const documentHtml = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <title>${escapeHtml(record.receiptNumber)}</title>
    <style>
      @page { size: ${paperSize}; margin: 10mm; }
      body { font: 12px Arial; color: #111827; }
      .receipt { position: relative; max-width: 720px; margin: auto; padding: 18px; border: 1px solid #94a3b8; }
      .watermark { position: absolute; inset: 45% 0 auto; text-align: center; font-size: 48px; font-weight: bold; color: #0f766e; opacity: .06; transform: rotate(-25deg); }
      .institution { text-align: center; border-bottom: 2px solid ${template.accentColor}; padding-bottom: 10px; }
      .institution strong { display: block; font-size: 19px; }
      .institution p { margin: 4px; white-space: normal; overflow-wrap: anywhere; word-break: normal; }
      .particulars { width: 100%; border-collapse: collapse; margin-top: 12px; }
      .particulars th, .particulars td { border: 1px solid #94a3b8; padding: 7px; }
      .amount { text-align: right; }
      .summary { margin-top: 12px; font-weight: bold; }
      .footer { text-align: center; margin-top: 8px; }
    </style>
  </head>
  <body>
    <main class="receipt">
      ${watermark}
      <header class="institution"><strong>${institutionName}</strong><p>${escapeHtml(branding.campusName)}</p><p>${institutionAddress}</p>${affiliation}</header>
      <h1>${escapeHtml(template.title)}</h1>
      <p>Receipt: <strong>${escapeHtml(record.receiptNumber)}</strong> · Student: <strong>${escapeHtml(record.studentName)}</strong> · Admission No.: <strong>${escapeHtml(branding.admissionNumber ?? "-")}</strong> · Date: ${escapeHtml(displayDate(record.paidAt))}</p>
      <table class="particulars"><thead><tr><th>Particulars</th><th class="amount">Amount</th></tr></thead><tbody>${lines}</tbody></table>
      <p class="summary">Paid now: ${escapeHtml(money(record.amountMinor))} · Total paid: ${escapeHtml(money(paidToDateMinor))} · Balance: ${escapeHtml(money(balanceMinor))}</p>
      <p>Amount in words: ${escapeHtml(amountInWords(record.amountMinor))}</p>
      <p>Mode: ${method} · Bank / UPI: ${bankOrUpi} · Received by: ${escapeHtml(receivedBy)}</p>
      <p>${isGatewayPayment ? "Payment Gateway Transaction ID" : "Reference / UTR"}: ${isGatewayPayment ? escapedGatewayId : reference}</p>
      ${note}
      <p class="footer">${escapeHtml(template.footerText ?? "Computer-generated receipt")} · ${escapeHtml(template.signatureLabel)}</p>
    </main>
  </body>
</html>`;
  const receipt: ReceiptView = {
    receiptNumber: record.receiptNumber,
    paymentId: record.id,
    status: record.status,
    student: {
      id: record.studentId,
      name: record.studentName,
      ...(branding.admissionNumber ? { admissionNumber: branding.admissionNumber } : {}),
    },
    campusId: record.campusId,
    academicYearId: record.academicYearId,
    currency: record.currency,
    amountMinor: record.amountMinor,
    method: record.method,
    allocations,
    paidAt: record.paidAt.toISOString(),
    issuedAt: record.createdAt.toISOString(),
    collectedBy: record.collectedBy,
    fileName: `${record.receiptNumber.replace(/[^A-Za-z0-9_-]/g, "-")}.pdf`,
    documentHtml,
    templateData,
    paperSize: template.paperSize,
  };
  if (gatewayId) receipt.gatewayTransactionId = gatewayId;
  if (officeReference) receipt.reference = officeReference;
  if (receiptNote) receipt.note = receiptNote;
  return receipt;
}
