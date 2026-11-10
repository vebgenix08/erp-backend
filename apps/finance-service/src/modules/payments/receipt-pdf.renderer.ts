import {
  PDFDocument,
  PageSizes,
  StandardFonts,
  rgb,
  degrees,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";
import type { FeeOrderRecord } from "../fee-orders/fee-orders.model";
import type { ReceiptTemplateRecord } from "../receipt-template/receipt-template.model";
import type { PaymentRecord } from "./payments.model";
import type { ReceiptBranding } from "./receipt-branding.repository";
import { PNG } from "pngjs";

export type ReceiptCopyMode = "STUDENT" | "BOTH";

interface ReceiptSource {
  payment: PaymentRecord;
  template: ReceiptTemplateRecord;
  orders: FeeOrderRecord[];
  branding: ReceiptBranding;
}

const ascii = (value: unknown) => String(value ?? "-").replace(/[^\x20-\x7E]/g, " ");
const fit = (value: unknown, max: number) => {
  const text = ascii(value);
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 3))}...`;
};
const money = (minor: number) =>
  `INR ${(minor / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

function fitTextToWidth(value: unknown, font: PDFFont, size: number, maxWidth: number) {
  const text = ascii(value);
  if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;
  let end = text.length;
  while (end > 1 && font.widthOfTextAtSize(`${text.slice(0, end)}...`, size) > maxWidth) end -= 1;
  return `${text.slice(0, end)}...`;
}

function centeredTextX(text: string, font: PDFFont, size: number, x: number, width: number) {
  return x + Math.max(0, (width - font.widthOfTextAtSize(text, size)) / 2);
}

const receiptAccent = rgb(30 / 255, 41 / 255, 59 / 255); // #1e293b from the supplied HTML
const officeBadge = rgb(51 / 255, 65 / 255, 85 / 255); // #334155 from .copy--office

const numberWords = [
  "",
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
const tensWords = [
  "",
  "",
  "Twenty",
  "Thirty",
  "Forty",
  "Fifty",
  "Sixty",
  "Seventy",
  "Eighty",
  "Ninety",
];

function belowThousand(value: number): string {
  if (value < 20) return numberWords[value] ?? "";
  if (value < 100) return `${tensWords[Math.floor(value / 10)]} ${numberWords[value % 10]}`.trim();
  return `${numberWords[Math.floor(value / 100)]} Hundred ${belowThousand(value % 100)}`.trim();
}

function amountInWords(minor: number): string {
  let value = Math.floor(Math.abs(minor) / 100);
  if (value === 0) return "Rupees Zero Only";
  const parts: string[] = [];
  const groups: Array<[number, string]> = [
    [10_000_000, "Crore"],
    [100_000, "Lakh"],
    [1_000, "Thousand"],
  ];
  for (const [unit, label] of groups) {
    if (value >= unit) {
      parts.push(`${belowThousand(Math.floor(value / unit))} ${label}`);
      value %= unit;
    }
  }
  if (value) parts.push(belowThousand(value));
  return `Rupees ${parts.join(" ")} Only`;
}

async function embedLogo(document: PDFDocument, branding: ReceiptBranding) {
  if (!branding.logoBytes) return undefined;
  try {
    if (branding.logoContentType?.toLowerCase().includes("png")) {
      return await document.embedPng(downsamplePngLogo(branding.logoBytes));
    }
    return await document.embedJpg(branding.logoBytes);
  } catch {
    return undefined;
  }
}

const MAX_RECEIPT_LOGO_EDGE = 640;

export function downsamplePngLogo(bytes: Uint8Array): Uint8Array {
  const image = PNG.sync.read(Buffer.from(bytes));
  const longestEdge = Math.max(image.width, image.height);
  if (longestEdge <= MAX_RECEIPT_LOGO_EDGE) return bytes;

  const scale = MAX_RECEIPT_LOGO_EDGE / longestEdge;
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const resized = new PNG({ width, height });

  for (let y = 0; y < height; y += 1) {
    const sourceY = Math.min(image.height - 1, Math.floor(y / scale));
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.min(image.width - 1, Math.floor(x / scale));
      const sourceOffset = (sourceY * image.width + sourceX) * 4;
      const targetOffset = (y * width + x) * 4;
      resized.data[targetOffset] = image.data[sourceOffset] ?? 0;
      resized.data[targetOffset + 1] = image.data[sourceOffset + 1] ?? 0;
      resized.data[targetOffset + 2] = image.data[sourceOffset + 2] ?? 0;
      resized.data[targetOffset + 3] = image.data[sourceOffset + 3] ?? 255;
    }
  }

  return PNG.sync.write(resized, { deflateLevel: 9 });
}

export async function renderReceiptPdf(
  input: ReceiptSource & { copyMode?: ReceiptCopyMode },
): Promise<Uint8Array> {
  const document = await PDFDocument.create();
  const [portraitWidth, portraitHeight] = PageSizes.A4;
  const page = document.addPage([portraitHeight, portraitWidth]);
  const regular = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const italic = await document.embedFont(StandardFonts.HelveticaOblique);
  const logo = await embedLogo(document, input.branding);
  const both = input.copyMode === "BOTH";
  const accent = receiptAccent;
  const margin = 12;
  const gap = 12;
  // A student-only receipt keeps the exact physical dimensions of one copy
  // from the dual layout so printed records remain consistent.
  const copyWidth = (page.getWidth() - margin * 2 - gap) / 2;
  const copyHeight = page.getHeight() - margin * 2;

  drawReceiptCopy(page, input, {
    x: margin,
    y: margin,
    width: copyWidth,
    height: copyHeight,
    label: "STUDENT COPY",
    accent,
    badge: accent,
    pale: rgb(241 / 255, 245 / 255, 249 / 255),
    regular,
    bold,
    italic,
    ...(logo ? { logo } : {}),
  });
  if (both) {
    const divider = margin + copyWidth + gap / 2;
    page.drawLine({
      start: { x: divider, y: 8 },
      end: { x: divider, y: page.getHeight() - 8 },
      dashArray: [3, 3],
      color: rgb(0.25, 0.28, 0.32),
    });
    page.drawText("X", { x: divider - 3, y: page.getHeight() - 12, size: 7, font: bold });
    drawReceiptCopy(page, input, {
      x: margin + copyWidth + gap,
      y: margin,
      width: copyWidth,
      height: copyHeight,
      label: "OFFICE COPY",
      accent,
      badge: officeBadge,
      pale: rgb(241 / 255, 245 / 255, 249 / 255),
      regular,
      bold,
      italic,
      ...(logo ? { logo } : {}),
    });
  }

  document.setTitle(input.payment.receiptNumber);
  document.setSubject(`${input.branding.institutionName} fee receipt`);

  // The supplied receipt is saved on an A4 portrait page with its receipt
  // sheet rotated into the lower half. Keep the receipt's existing internal
  // layout and rotate the finished landscape sheet as one unit.
  const sheetBytes = await document.save();
  const output = await PDFDocument.create();
  const portraitPage = output.addPage([portraitWidth, portraitHeight]);
  const [sheet] = await output.embedPdf(sheetBytes);
  if (!sheet) throw new Error("Receipt sheet could not be embedded");
  portraitPage.drawPage(sheet, {
    x: portraitWidth,
    y: 0,
    rotate: degrees(90),
  });
  output.setTitle(input.payment.receiptNumber);
  output.setSubject(`${input.branding.institutionName} fee receipt`);
  return output.save();
}

interface CopyLayout {
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  accent: ReturnType<typeof rgb>;
  badge: ReturnType<typeof rgb>;
  pale: ReturnType<typeof rgb>;
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
  logo?: PDFImage;
}

function drawReceiptCopy(page: PDFPage, source: ReceiptSource, layout: CopyLayout) {
  const { payment, template, orders, branding } = source;
  const { x, y, width, height, accent, badge, pale, regular, bold, italic, logo } = layout;
  const scale = Math.min(1.08, width / 390, height / 535);
  const u = (value: number) => value * scale;
  const pad = u(8);
  const innerX = x + pad;
  const innerWidth = width - pad * 2;

  page.drawRectangle({ x, y, width, height, borderWidth: 0.75, borderColor: accent });
  page.drawRectangle({
    x: x + width - u(86),
    y: y + height - u(9),
    width: u(72),
    height: u(18),
    color: badge,
  });
  page.drawText(layout.label, {
    x: x + width - u(78),
    y: y + height - u(3),
    size: u(7.5),
    font: bold,
    color: rgb(1, 1, 1),
  });

  if (logo && template.showInstitutionLogo) {
    const headerScale = Math.min(u(56) / logo.width, u(56) / logo.height);
    page.drawImage(logo, {
      x: innerX + u(3),
      y: y + height - u(70),
      width: logo.width * headerScale,
      height: logo.height * headerScale,
    });
    const watermarkScale = Math.min(u(210) / logo.width, u(210) / logo.height);
    page.drawImage(logo, {
      x: x + (width - logo.width * watermarkScale) / 2,
      y: y + (height - logo.height * watermarkScale) / 2,
      width: logo.width * watermarkScale,
      height: logo.height * watermarkScale,
      opacity: 0.045,
    });
  }

  const logoReservedWidth = logo && template.showInstitutionLogo ? u(61) : 0;
  // Reserve the logo width on both sides. This keeps branding text centered
  // against the receipt border instead of centering it in the space after the logo.
  const headerX = innerX + logoReservedWidth;
  const headerWidth = innerWidth - logoReservedWidth * 2;
  const institutionSize = u(15);
  const institutionName = fitTextToWidth(
    branding.institutionName,
    bold,
    institutionSize,
    headerWidth,
  );
  page.drawText(institutionName, {
    x: centeredTextX(institutionName, bold, institutionSize, headerX, headerWidth),
    y: y + height - u(27),
    size: institutionSize,
    font: bold,
    color: accent,
  });
  const campusSize = u(8.5);
  const campusName = fitTextToWidth(branding.campusName, bold, campusSize, headerWidth);
  page.drawText(campusName, {
    x: centeredTextX(campusName, bold, campusSize, headerX, headerWidth),
    y: y + height - u(44),
    size: campusSize,
    font: bold,
  });
  if (template.showInstitutionAddress) {
    const detailSize = u(6.2);
    const address = fitTextToWidth(branding.address, regular, detailSize, headerWidth);
    page.drawText(address, {
      x: centeredTextX(address, regular, detailSize, headerX, headerWidth),
      y: y + height - u(56),
      size: detailSize,
      font: regular,
    });
    const contact = fitTextToWidth(
      [branding.contactPhone, branding.contactEmail].filter(Boolean).join("  |  "),
      regular,
      detailSize,
      headerWidth,
    );
    page.drawText(contact, {
      x: centeredTextX(contact, regular, detailSize, headerX, headerWidth),
      y: y + height - u(67),
      size: detailSize,
      font: regular,
    });
  }
  let cursor = y + height - u(82);
  page.drawLine({
    start: { x: innerX, y: cursor },
    end: { x: innerX + innerWidth, y: cursor },
    thickness: 0.8,
    color: accent,
  });
  const receiptTitle = fit(template.title.toUpperCase(), 28);
  const receiptTitleSize = u(receiptTitle.length > 18 ? 8 : 11);
  const receiptTitleWidth = bold.widthOfTextAtSize(receiptTitle, receiptTitleSize);
  const receiptTitleBoxWidth = Math.min(innerWidth, receiptTitleWidth + u(22));
  page.drawRectangle({
    x: x + (width - receiptTitleBoxWidth) / 2,
    y: cursor - u(11),
    width: receiptTitleBoxWidth,
    height: u(21),
    color: accent,
  });
  page.drawText(receiptTitle, {
    x: x + (width - receiptTitleWidth) / 2,
    y: cursor - u(4),
    size: receiptTitleSize,
    font: bold,
    color: rgb(1, 1, 1),
  });

  cursor -= u(31);
  if (template.headerText) {
    page.drawText(fit(template.headerText, 95), {
      x: innerX,
      y: cursor + u(8),
      size: u(5.6),
      font: italic,
      color: accent,
    });
  }
  const studentRows = [
    ["Student Name", payment.studentName, "Receipt No.", payment.receiptNumber],
    [
      "Date of Birth",
      branding.dateOfBirth
        ? new Date(branding.dateOfBirth).toLocaleDateString("en-IN", {
            day: "2-digit",
            month: "short",
            year: "numeric",
            timeZone: "Asia/Kolkata",
          })
        : "-",
      "Payment Date",
      payment.paidAt.toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        timeZone: "Asia/Kolkata",
      }),
    ],
    [
      "Admission No.",
      branding.admissionNumber ?? "-",
      "Collected By",
      branding.collectedByName ?? "Authorized cashier",
    ],
    [
      "Class / Section",
      [branding.className, branding.sectionName].filter(Boolean).join(" - ") || "-",
      "Academic Year",
      branding.academicYearName,
    ],
  ];
  studentRows.forEach((row, index) =>
    drawFourColumnRow(page, row, innerX, cursor - u(index * 13), innerWidth, regular, bold, scale),
  );
  cursor -= u(55);

  cursor = drawSectionTitle(
    page,
    "FEE PARTICULARS",
    innerX,
    cursor,
    innerWidth,
    u(15),
    accent,
    accent,
    bold,
    scale,
    true,
  );
  const columns = [0, 0.08, 0.38, 0.57, 0.75, 0.88, 1].map((ratio) => innerX + innerWidth * ratio);
  const headings = ["Sl.No.", "Fee Head", "Total Amount", "Previous Paid", "Paid Now", "Balance"];
  page.drawRectangle({
    x: innerX,
    y: cursor - u(18),
    width: innerWidth,
    height: u(18),
    borderWidth: 0.4,
    borderColor: accent,
    color: pale,
  });
  headings.forEach((heading, index) =>
    page.drawText(heading, {
      x: (columns[index] ?? innerX) + u(2),
      y: cursor - u(11),
      size: u(5.1),
      font: bold,
    }),
  );
  cursor -= u(18);

  const allocationByOrder = new Map(
    payment.allocations.map((allocation) => [allocation.feeOrderId, allocation]),
  );
  const rows = orders
    .flatMap((order) => {
      const allocation = allocationByOrder.get(order.id);
      const currentByCharge = new Map(
        (allocation?.chargeAllocations ?? []).map((charge) => [
          charge.chargeId,
          charge.amountMinor,
        ]),
      );
      return order.charges
        .filter((charge) => charge.amountMinor > 0)
        .map((charge) => {
          const paidNow = currentByCharge.get(charge.id) ?? 0;
          return {
            label: charge.label,
            totalMinor: charge.amountMinor,
            previousPaidMinor: Math.max(0, charge.paidMinor - paidNow),
            paidNowMinor: paidNow,
            balanceMinor: charge.balanceMinor,
          };
        });
    })
    .slice(0, 7);

  rows.forEach((row, rowIndex) => {
    const rowHeight = u(17);
    page.drawRectangle({
      x: innerX,
      y: cursor - rowHeight,
      width: innerWidth,
      height: rowHeight,
      borderWidth: 0.35,
      borderColor: rgb(0.55, 0.59, 0.63),
    });
    columns.slice(1, -1).forEach((columnX) =>
      page.drawLine({
        start: { x: columnX, y: cursor - rowHeight },
        end: { x: columnX, y: cursor },
        thickness: 0.3,
        color: rgb(0.55, 0.59, 0.63),
      }),
    );
    const values = [
      String(rowIndex + 1),
      fit(row.label, 23),
      money(row.totalMinor).replace("INR ", ""),
      money(row.previousPaidMinor).replace("INR ", ""),
      money(row.paidNowMinor).replace("INR ", ""),
      money(row.balanceMinor).replace("INR ", ""),
    ];
    values.forEach((value, index) =>
      page.drawText(value, {
        x: (columns[index] ?? innerX) + u(2),
        y: cursor - u(11),
        size: u(5.4),
        font: index === 1 ? regular : bold,
      }),
    );
    cursor -= rowHeight;
  });

  const totalOrder = orders.reduce((sum, order) => sum + order.totalMinor, 0);
  const totalPaid = orders.reduce((sum, order) => sum + order.paidMinor, 0);
  const totalBalance = orders.reduce((sum, order) => sum + order.balanceMinor, 0);
  const previousPaid = Math.max(0, totalPaid - payment.amountMinor);

  const totalRowY = cursor - u(15);
  page.drawRectangle({
    x: innerX,
    y: totalRowY,
    width: innerWidth,
    height: u(15),
    borderWidth: 0.5,
    borderColor: accent,
    color: pale,
  });
  [
    "Total",
    money(totalOrder).replace("INR ", ""),
    money(previousPaid).replace("INR ", ""),
    money(payment.amountMinor).replace("INR ", ""),
    money(totalBalance).replace("INR ", ""),
  ].forEach((value, index) => {
    page.drawText(value, {
      x: (columns[index + 1] ?? innerX) + u(2),
      y: totalRowY + u(5),
      size: u(5.1),
      font: bold,
      color: accent,
    });
  });
  cursor = totalRowY - u(5);

  const totals = [
    ["TOTAL FEE", totalOrder],
    ["PAID BEFORE", previousPaid],
    ["PAID NOW", payment.amountMinor],
    ["BALANCE", totalBalance],
  ] as const;
  const totalsTop = cursor - u(4);
  const totalsHeight = u(27);
  totals.forEach(([label, amount], index) => {
    const cellX = innerX + (innerWidth * index) / totals.length;
    const cellWidth = innerWidth / totals.length;
    page.drawRectangle({
      x: cellX,
      y: totalsTop - totalsHeight,
      width: cellWidth,
      height: totalsHeight,
      borderWidth: 0.45,
      borderColor: rgb(0.55, 0.59, 0.63),
      ...(index === 2 ? { color: pale } : {}),
    });
    page.drawText(label, {
      x: cellX + u(3),
      y: totalsTop - u(9),
      size: u(4.5),
      font: bold,
      color: index === 2 ? accent : rgb(0.2, 0.25, 0.32),
    });
    page.drawText(money(amount), {
      x: cellX + u(3),
      y: totalsTop - u(20),
      size: u(6.3),
      font: bold,
      color: index === 3 ? rgb(0.7, 0.12, 0.1) : accent,
    });
  });
  const wordsY = totalsTop - totalsHeight - u(3);
  page.drawRectangle({
    x: innerX,
    y: wordsY - u(15),
    width: innerWidth,
    height: u(15),
    borderWidth: 0.4,
    borderColor: rgb(0.55, 0.59, 0.63),
    color: rgb(0.99, 0.99, 0.99),
  });
  page.drawText(`AMOUNT IN WORDS: ${fit(amountInWords(payment.amountMinor), 88)}`, {
    x: innerX + u(4),
    y: wordsY - u(9),
    size: u(5.5),
    font: italic,
  });

  const paymentDetailsY = wordsY - u(19);
  drawSectionTitle(
    page,
    "PAYMENT DETAILS",
    innerX,
    paymentDetailsY,
    innerWidth,
    u(12),
    accent,
    pale,
    bold,
    scale,
  );
  const bankOrUpi = ["UPI", "BANK_TRANSFER", "ONLINE"].includes(payment.method)
    ? (payment.reference ?? "-")
    : "-";
  const detailColumns = [innerX, innerX + innerWidth / 3, innerX + (innerWidth * 2) / 3];
  const detailValues: Array<[string, string]> = [
    ["Mode", payment.method.replaceAll("_", " ")],
    ["Bank / UPI Reference", bankOrUpi],
    [
      "Date",
      payment.paidAt.toLocaleDateString("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" }),
    ],
    ["Received By", branding.collectedByName ?? "Authorized cashier"],
    ["Paid Amount", money(payment.amountMinor)],
    ["Reference / UTR", payment.reference ?? "-"],
  ];
  detailValues.forEach(([label, value], index) => {
    const column = index % 3;
    const row = Math.floor(index / 3);
    const cellX = detailColumns[column] ?? innerX;
    const cellY = paymentDetailsY - u(12) - u(row * 14);
    page.drawRectangle({
      x: cellX,
      y: cellY - u(11),
      width: innerWidth / 3,
      height: u(13),
      borderWidth: 0.35,
      borderColor: rgb(0.55, 0.59, 0.63),
    });
    page.drawText(label.toUpperCase(), {
      x: cellX + u(3),
      y: cellY - u(4),
      size: u(4.3),
      font: bold,
      color: rgb(0.39, 0.45, 0.55),
    });
    page.drawText(fit(value, 24), {
      x: cellX + u(3),
      y: cellY - u(9),
      size: u(5.1),
      font: regular,
    });
  });
  page.drawRectangle({
    x: innerX,
    y: y + u(43),
    width: innerWidth,
    height: u(12),
    borderWidth: 0.35,
    borderColor: rgb(0.55, 0.59, 0.63),
  });
  page.drawText(`NOTE: ${fit(payment.note || "-", 110)}`, {
    x: innerX + u(3),
    y: y + u(47),
    size: u(4.5),
    font: regular,
    color: rgb(0.39, 0.45, 0.55),
  });

  const footerY = y + u(18);
  page.drawText(
    fit(
      template.footerText ||
        "This is a computer generated receipt and does not require any signature.",
      90,
    ),
    {
      x: innerX,
      y: footerY + u(20),
      size: u(5.8),
      font: regular,
    },
  );
  page.drawLine({
    start: { x: innerX, y: footerY + u(10) },
    end: { x: innerX + innerWidth, y: footerY + u(10) },
    thickness: 0.5,
    color: accent,
  });
  page.drawText(ascii(template.signatureLabel || "Authorized Signatory"), {
    x: innerX + innerWidth - u(85),
    y: footerY - u(2),
    size: u(6.5),
    font: bold,
    color: accent,
  });
}

function drawSectionTitle(
  page: PDFPage,
  title: string,
  x: number,
  cursor: number,
  width: number,
  height: number,
  accent: ReturnType<typeof rgb>,
  fill: ReturnType<typeof rgb>,
  bold: PDFFont,
  scale: number,
  inverse = false,
) {
  page.drawRectangle({
    x,
    y: cursor - height,
    width,
    height,
    borderWidth: 0.45,
    borderColor: accent,
    color: fill,
  });
  const titleWidth = title.length * 4.1 * scale;
  page.drawText(title, {
    x: x + (width - titleWidth) / 2,
    y: cursor - height + 4 * scale,
    size: 7 * scale,
    font: bold,
    color: inverse ? rgb(1, 1, 1) : accent,
  });
  return cursor - height;
}

function drawFourColumnRow(
  page: PDFPage,
  values: string[],
  x: number,
  y: number,
  width: number,
  regular: PDFFont,
  bold: PDFFont,
  scale: number,
) {
  const half = width / 2;
  const positions = [x + 4 * scale, x + 74 * scale, x + half + 4 * scale, x + half + 78 * scale];
  values.forEach((value, index) => {
    if (!value) return;
    page.drawText(fit(value, index % 2 ? 27 : 19), {
      x: positions[index] ?? x,
      y: y - 10 * scale,
      size: 6 * scale,
      font: index % 2 ? bold : regular,
    });
  });
}
