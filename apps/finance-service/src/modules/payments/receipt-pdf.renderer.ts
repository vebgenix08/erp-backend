import {
  PDFDocument,
  PageSizes,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";
import { receiptCredit } from "./receipt-credit";
import type { FeeOrderRecord } from "../fee-orders/fee-orders.model";
import type { ReceiptTemplateRecord } from "../receipt-template/receipt-template.model";
import type { PaymentRecord } from "./payments.model";
import type { ReceiptBranding } from "./receipt-branding.repository";
import { PNG } from "pngjs";
import {
  gatewayTransactionId as getGatewayTransactionId,
  officePaymentReference,
  paymentBankOrUpi,
  paymentReceivedBy,
} from "./gateway-payment-display";

export type ReceiptCopyMode = "STUDENT" | "BOTH";
export type ReceiptPageLayout = "SHEET" | "FULL_PAGE";

interface ReceiptSource {
  payment: PaymentRecord;
  template: ReceiptTemplateRecord;
  orders: FeeOrderRecord[];
  branding: ReceiptBranding;
}

const ascii = (value: unknown) =>
  String(value ?? "-")
    .replace(/[–—]/g, "-")
    .replace(/[^\x20-\x7E]/g, " ");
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

export function wrapReceiptText(value: unknown, font: PDFFont, size: number, maxWidth: number) {
  const words = ascii(value).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines: string[] = [];
  let line = "";
  for (const originalWord of words) {
    let word = originalWord;
    while (word && font.widthOfTextAtSize(word, size) > maxWidth) {
      let split = 1;
      while (
        split < word.length &&
        font.widthOfTextAtSize(word.slice(0, split + 1), size) <= maxWidth
      )
        split += 1;
      if (line) lines.push(line);
      lines.push(word.slice(0, split));
      line = "";
      word = word.slice(split);
    }
    const candidate = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(candidate, size) > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function drawCenteredLines(
  page: PDFPage,
  lines: string[],
  font: PDFFont,
  size: number,
  x: number,
  width: number,
  firstY: number,
  lineHeight: number,
  color = rgb(0, 0, 0),
) {
  lines.forEach((text, index) => {
    page.drawText(text, {
      x: centeredTextX(text, font, size, x, width),
      y: firstY - index * lineHeight,
      size,
      font,
      color,
    });
  });

  return lines.length ? firstY - (lines.length - 1) * lineHeight : firstY;
}

export function fitReceiptInstitutionName(
  value: unknown,
  font: PDFFont,
  maxSize: number,
  maxWidth: number,
) {
  const text = ascii(value);
  const measuredWidth = font.widthOfTextAtSize(text, maxSize);
  const size = measuredWidth > maxWidth ? (maxSize * maxWidth * 0.98) / measuredWidth : maxSize;
  return { text, size };
}

export function receiptCopyScale(width: number, height: number) {
  // Preserve the scale used by the approved renderer for each copy size.
  return Math.min(width / 390, height / 535);
}

function centeredTextX(text: string, font: PDFFont, size: number, x: number, width: number) {
  return x + Math.max(0, (width - font.widthOfTextAtSize(text, size)) / 2);
}

const receiptAccent = rgb(30 / 255, 41 / 255, 59 / 255); // #1e293b from the supplied HTML
const officeBadge = rgb(51 / 255, 65 / 255, 85 / 255); // #334155 from .copy--office
const paymentGreen = rgb(21 / 255, 128 / 255, 61 / 255); // #15803d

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
  input: ReceiptSource & { copyMode?: ReceiptCopyMode; pageLayout?: ReceiptPageLayout },
): Promise<Uint8Array> {
  const document = await PDFDocument.create();
  const [pageWidth, pageHeight] = PageSizes.A4;
  const fullPage = input.pageLayout === "FULL_PAGE";
  const page = document.addPage(fullPage ? PageSizes.A4 : [pageHeight, pageWidth]);
  const regular = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const italic = await document.embedFont(StandardFonts.HelveticaOblique);
  const logo = await embedLogo(document, input.branding);
  const both = input.copyMode === "BOTH";
  if (fullPage && both) throw new Error("full-page layout supports the student copy only");
  const accent = receiptAccent;
  const margin = fullPage ? 24 : 12;
  const gap = 12;
  // A student-only receipt keeps the exact physical dimensions of one copy
  // from the dual layout so printed records remain consistent.
  const copyWidth = fullPage
    ? page.getWidth() - margin * 2
    : (page.getWidth() - margin * 2 - gap) / 2;
  const copyHeight = page.getHeight() - margin * 2;

  const studentCopyBounds = drawReceiptCopy(page, input, {
    x: fullPage || both ? margin : margin + copyWidth + gap,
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
      start: { x: divider, y: studentCopyBounds.bottom },
      end: { x: divider, y: studentCopyBounds.top },
      dashArray: [3, 3],
      color: rgb(0.25, 0.28, 0.32),
    });
    page.drawText("X", { x: divider - 3, y: studentCopyBounds.top - 10, size: 7, font: bold });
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
  return document.save();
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

export function receiptCopyBadgeLayout(x: number, width: number, top: number, scale: number) {
  const u = (value: number) => value * scale;
  return {
    x: x + width - u(86),
    y: top - u(18),
    width: u(72),
    height: u(18),
    textX: x + width - u(78),
    textY: top - u(13),
    textSize: u(7.5),
  };
}

function drawReceiptCopy(page: PDFPage, source: ReceiptSource, layout: CopyLayout) {
  const { payment, template, orders, branding } = source;
  const { x, y, width, height, accent, badge, pale, regular, bold, italic, logo } = layout;
  const scale = receiptCopyScale(width, height);
  const u = (value: number) => value * scale;
  const pad = u(8);
  const innerX = x + pad;
  const innerWidth = width - pad * 2;

  const top = y + height;
  const copyBadge = receiptCopyBadgeLayout(x, width, top, scale);
  page.drawRectangle({
    x: copyBadge.x,
    y: copyBadge.y,
    width: copyBadge.width,
    height: copyBadge.height,
    color: badge,
  });
  page.drawText(layout.label, {
    x: copyBadge.textX,
    y: copyBadge.textY,
    size: copyBadge.textSize,
    font: bold,
    color: rgb(1, 1, 1),
  });

  const hasLogo = Boolean(logo && template.showInstitutionLogo);
  const logoEdge = hasLogo ? Math.min(u(54), innerWidth * 0.16, height * 0.12) : 0;
  const logoReservedWidth = hasLogo ? logoEdge + u(10) : 0;
  // Reserve the logo width on both sides so branding text stays centered
  // against the receipt border instead of shifting off-center.
  const headerX = innerX + logoReservedWidth;
  const headerWidth = innerWidth - logoReservedWidth * 2;

  const instMaxSize = u(13.5);
  const instMinSize = u(11.2);
  const fittedInst = fitReceiptInstitutionName(
    branding.institutionName,
    bold,
    instMaxSize,
    headerWidth,
  );
  const institutionSize = Math.max(instMinSize, fittedInst.size);
  const institutionLines =
    bold.widthOfTextAtSize(fittedInst.text, institutionSize) <= headerWidth
      ? [fittedInst.text]
      : wrapReceiptText(branding.institutionName, bold, institutionSize, headerWidth);
  const instLineHeight = institutionSize * 1.18;
  const headerTopY = top - u(34);
  const instEndY = drawCenteredLines(
    page,
    institutionLines,
    bold,
    institutionSize,
    headerX,
    headerWidth,
    headerTopY,
    instLineHeight,
    accent,
  );

  const campusSize = u(10);
  const campusLines = wrapReceiptText(branding.campusName, bold, campusSize, headerWidth);
  const campusStartY = instEndY - u(14.5);
  const campusEndY = drawCenteredLines(
    page,
    campusLines,
    bold,
    campusSize,
    headerX,
    headerWidth,
    campusStartY,
    u(12),
    rgb(0.06, 0.09, 0.16),
  );
  let headerEndY = campusEndY;
  if (template.showInstitutionAddress) {
    const addressSize = u(7.6);
    const addressLines = wrapReceiptText(branding.address ?? "", regular, addressSize, headerWidth);
    const addressStartY = headerEndY - u(11);
    const addressEndY = addressLines.length
      ? drawCenteredLines(
          page,
          addressLines,
          regular,
          addressSize,
          headerX,
          headerWidth,
          addressStartY,
          u(9.6),
          rgb(0.28, 0.33, 0.41),
        )
      : headerEndY;
    const contactSize = u(7.3);
    const contactText = [branding.contactPhone, branding.contactEmail]
      .filter(Boolean)
      .join("  |  ");
    const contactLines = wrapReceiptText(contactText, regular, contactSize, headerWidth);
    const contactStartY = addressEndY - (addressLines.length ? u(10.5) : u(11));
    headerEndY = contactLines.length
      ? drawCenteredLines(
          page,
          contactLines,
          regular,
          contactSize,
          headerX,
          headerWidth,
          contactStartY,
          u(9.2),
          rgb(0.28, 0.33, 0.41),
        )
      : addressEndY;
  }
  const affiliationHeader = branding.academicUnitResolved
    ? branding.affiliationLine
    : template.headerText;
  if (affiliationHeader) {
    const affiliationSize = u(6.8);
    const affiliationLines = wrapReceiptText(affiliationHeader, bold, affiliationSize, headerWidth);
    headerEndY = affiliationLines.length
      ? drawCenteredLines(
          page,
          affiliationLines,
          bold,
          affiliationSize,
          headerX,
          headerWidth,
          headerEndY - u(10),
          u(8.6),
          rgb(0.39, 0.45, 0.55),
        )
      : headerEndY;
  }

  if (logo && hasLogo) {
    const headerScale = Math.min(logoEdge / logo.width, logoEdge / logo.height);
    const drawnWidth = logo.width * headerScale;
    const drawnHeight = logo.height * headerScale;
    const headerBlockTop = headerTopY + institutionSize * 0.85;
    const headerBlockBottom = headerEndY - u(2);
    const centeredLogoY =
      headerBlockBottom + (headerBlockTop - headerBlockBottom - drawnHeight) / 2;
    page.drawImage(logo, {
      x: innerX + u(4) + (logoEdge - drawnWidth) / 2,
      y: Math.min(top - drawnHeight - u(8), Math.max(headerEndY - u(4), centeredLogoY)),
      width: drawnWidth,
      height: drawnHeight,
    });
  }

  const titleLineY = headerEndY - u(17);
  page.drawLine({
    start: { x: innerX, y: titleLineY },
    end: { x: innerX + innerWidth, y: titleLineY },
    thickness: 0.8,
    color: accent,
  });
  const receiptTitle = fit(template.title.toUpperCase(), 28);
  const receiptTitleSize = receiptTitle.length > 18 ? u(7.6) : u(9.2);
  const receiptTitleWidth = bold.widthOfTextAtSize(receiptTitle, receiptTitleSize);
  const receiptTitleBoxWidth = Math.min(innerWidth, receiptTitleWidth + u(22));
  const titleBoxHeight = u(19);
  const titleBoxY = titleLineY - titleBoxHeight / 2;
  page.drawRectangle({
    x: x + (width - receiptTitleBoxWidth) / 2,
    y: titleBoxY,
    width: receiptTitleBoxWidth,
    height: titleBoxHeight,
    color: accent,
  });
  page.drawText(receiptTitle, {
    x: x + (width - receiptTitleWidth) / 2,
    y: titleBoxY + (titleBoxHeight - receiptTitleSize * 0.72) / 2,
    size: receiptTitleSize,
    font: bold,
    color: rgb(1, 1, 1),
  });

  let cursor = titleLineY - u(24);
  const studentRows = [
    ["Student Name", payment.studentName, "Receipt No.", payment.receiptNumber],
    [
      "Admission No.",
      branding.admissionNumber ?? "-",
      "Payment Date",
      payment.paidAt.toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        timeZone: "Asia/Kolkata",
      }),
    ],
    [
      "Class / Section",
      [branding.className, branding.sectionName].filter(Boolean).join(" - ") || "-",
      "Academic Year",
      branding.academicYearName,
    ],
  ];
  drawStudentDetailsTable(
    page,
    studentRows,
    innerX,
    cursor,
    innerWidth,
    regular,
    bold,
    pale,
    scale,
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
  const columns = [0, 0.07, 0.42, 0.58, 0.72, 0.86, 1].map((ratio) => innerX + innerWidth * ratio);
  const headings = ["Sl. No.", "Fee Head", "Total Amount", "Previous Paid", "Paid Now", "Balance"];
  page.drawRectangle({
    x: innerX,
    y: cursor - u(18),
    width: innerWidth,
    height: u(18),
    borderWidth: 0.4,
    borderColor: accent,
    color: pale,
  });
  headings.forEach((heading, index) => {
    const startX = columns[index] ?? innerX;
    const endX = columns[index + 1] ?? innerX + innerWidth;
    const size = u(5.1);
    const availableWidth = endX - startX - u(6);
    const lines = wrapReceiptText(heading, bold, size, availableWidth);
    const lineHeight = u(5.6);
    const blockHeight = Math.max(0, lines.length - 1) * lineHeight;
    drawCenteredLines(
      page,
      lines,
      bold,
      size,
      startX + u(3),
      availableWidth,
      cursor - u(9) + blockHeight / 2,
      lineHeight,
    );
  });
  cursor -= u(18);

  const allocationByOrder = new Map(
    payment.allocations.map((allocation) => [allocation.feeOrderId, allocation]),
  );
  const rows = orders.flatMap((order) => {
    const allocation = allocationByOrder.get(order.id);
    const currentByCharge = new Map(
      (allocation?.chargeAllocations ?? []).map((charge) => [charge.chargeId, charge.amountMinor]),
    );
    return order.charges
      .filter((charge) => charge.amountMinor > 0)
      .map((charge) => {
        const paidNow = currentByCharge.get(charge.id) ?? 0;
        return {
          label: charge.label,
          totalMinor: charge.amountMinor,
          previousPaidMinor: Math.max(0, charge.paidMinor - paidNow) + (charge.creditMinor ?? 0),
          paidNowMinor: paidNow,
          balanceMinor:
            order.closureReason === "CAMPUS_TRANSFER" && order.status === "CLOSED"
              ? 0
              : charge.balanceMinor,
        };
      });
  });

  const rowHeight = Math.min(u(17), Math.max(u(7), (cursor - y - u(245)) / rows.length));
  rows.forEach((row, rowIndex) => {
    page.drawRectangle({
      x: innerX,
      y: cursor - rowHeight,
      width: innerWidth,
      height: rowHeight,
      borderWidth: 0.35,
      borderColor: rgb(0.55, 0.59, 0.63),
      ...(rowIndex % 2 === 1 ? { color: rgb(248 / 255, 250 / 255, 252 / 255) } : {}),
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
      row.label,
      money(row.totalMinor).replace("INR ", ""),
      money(row.previousPaidMinor).replace("INR ", ""),
      money(row.paidNowMinor).replace("INR ", ""),
      money(row.balanceMinor).replace("INR ", ""),
    ];
    values.forEach((value, index) => {
      const startX = columns[index] ?? innerX;
      const endX = columns[index + 1] ?? innerX + innerWidth;
      const font = index === 1 ? regular : bold;
      const size = Math.min(u(5.4), rowHeight * 0.42);
      const textWidth = font.widthOfTextAtSize(value, size);
      const xPosition = index >= 2 ? endX - u(2) - textWidth : startX + u(2);
      page.drawText(fitTextToWidth(value, font, size, endX - startX - u(4)), {
        x: index >= 2 ? Math.max(startX + u(2), xPosition) : xPosition,
        y: cursor - rowHeight / 2 - size / 3,
        size,
        font,
      });
    });
    cursor -= rowHeight;
  });

  const totalOrder = orders.reduce((sum, order) => sum + order.totalMinor, 0);
  const credit = receiptCredit(orders, money);
  const totalBalance = orders.reduce((sum, order) => sum + order.balanceMinor, 0);
  const previousPaid = Math.max(0, credit.paidToDate - payment.amountMinor);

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
  columns.slice(2, -1).forEach((columnX) =>
    page.drawLine({
      start: { x: columnX, y: totalRowY },
      end: { x: columnX, y: totalRowY + u(15) },
      thickness: 0.35,
      color: rgb(0.55, 0.59, 0.63),
    }),
  );
  page.drawText("Total", {
    x: innerX + u(2),
    y: totalRowY + u(5),
    size: u(5.1),
    font: bold,
    color: accent,
  });
  [totalOrder, previousPaid, payment.amountMinor, totalBalance].forEach((amount, index) => {
    const left = columns[index + 2] ?? innerX;
    const right = columns[index + 3] ?? innerX + innerWidth;
    const value = money(amount).replace("INR ", "");
    const size = u(5.1);
    page.drawText(value, {
      x: Math.max(left + u(2), right - u(2) - bold.widthOfTextAtSize(value, size)),
      y: totalRowY + u(5),
      size,
      font: bold,
      color: accent,
    });
  });
  cursor = totalRowY - u(5);

  const totals = [
    ["TOTAL FEE", totalOrder],
    ["TOTAL PAID (BEFORE)", previousPaid],
    ["PAID (NOW)", payment.amountMinor],
    ["BALANCE", totalBalance],
  ] as const;
  const totalsTop = cursor - u(4);
  const totalsHeight = u(27);
  totals.forEach(([label, amount], index) => {
    const cellX = innerX + (innerWidth * index) / totals.length;
    const cellWidth = innerWidth / totals.length;
    const isPaidNow = index === 2;
    page.drawRectangle({
      x: cellX,
      y: totalsTop - totalsHeight,
      width: cellWidth,
      height: totalsHeight,
      borderWidth: 0.45,
      borderColor: rgb(0.55, 0.59, 0.63),
    });
    const labelSize = u(4.5);
    page.drawText(label, {
      x: centeredTextX(label, bold, labelSize, cellX, cellWidth),
      y: totalsTop - u(9),
      size: labelSize,
      font: bold,
      color: isPaidNow ? paymentGreen : rgb(0.2, 0.25, 0.32),
    });
    const amountText = money(amount);
    const amountSize = u(8.2);
    page.drawText(amountText, {
      x: centeredTextX(amountText, bold, amountSize, cellX, cellWidth),
      y: totalsTop - u(21),
      size: amountSize,
      font: bold,
      color: isPaidNow ? paymentGreen : index === 3 ? rgb(0.7, 0.12, 0.1) : accent,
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
    y: wordsY - u(9.5),
    size: u(5.5),
    font: italic,
  });

  const paymentDetailsY = wordsY - u(19);
  const paymentSectionHeight = u(12);
  drawSectionTitle(
    page,
    "PAYMENT DETAILS",
    innerX,
    paymentDetailsY,
    innerWidth,
    paymentSectionHeight,
    accent,
    officeBadge,
    bold,
    scale,
    true,
  );
  const isGatewayPayment = payment.method === "ONLINE";
  const gatewayId = getGatewayTransactionId(payment);
  const officeReference = officePaymentReference(payment);
  // Office collection method is already shown in Mode. Only repeat a distinct
  // gateway channel/bank here; legacy office payments do not store bank detail.
  const bankOrUpi = paymentBankOrUpi(payment);
  const paymentReferenceValue = isGatewayPayment ? (gatewayId ?? "-") : (officeReference ?? "-");
  const detailColRatios = [0.28, 0.36, 0.36];
  const detailColWidths = detailColRatios.map((ratio) => innerWidth * ratio);
  const detailColumns = [
    innerX,
    innerX + (detailColWidths[0] ?? 0),
    innerX + (detailColWidths[0] ?? 0) + (detailColWidths[1] ?? 0),
  ];
  const detailRowHeight = u(24.5);
  const detailValues: Array<[string, string]> = [
    ["Mode", template.showPaymentMethod ? payment.method.replaceAll("_", " ") : "Hidden"],
    ["Bank / UPI", bankOrUpi],
    [
      "Date",
      payment.paidAt.toLocaleDateString("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" }),
    ],
    ["Paid Amount", money(payment.amountMinor)],
    ["Received By", paymentReceivedBy(payment, branding.collectedByName)],
    [
      isGatewayPayment ? "Payment Gateway Transaction ID" : "Reference / UTR",
      template.showPaymentReference ? paymentReferenceValue : "Hidden",
    ],
  ];
  detailValues.forEach(([label, value], index) => {
    const column = index % 3;
    const row = Math.floor(index / 3);
    const cellX = detailColumns[column] ?? innerX;
    const cellWidth = detailColWidths[column] ?? innerWidth / 3;
    const cellTop = paymentDetailsY - paymentSectionHeight - row * detailRowHeight;
    page.drawRectangle({
      x: cellX,
      y: cellTop - detailRowHeight,
      width: cellWidth,
      height: detailRowHeight,
      borderWidth: 0.35,
      borderColor: rgb(0.55, 0.59, 0.63),
    });
    const detailLabelSize = Math.min(u(4.8), (cellWidth - u(8)) / Math.max(1, label.length * 0.52));
    page.drawText(label.toUpperCase(), {
      x: cellX + u(4),
      y: cellTop - u(7.5),
      size: detailLabelSize,
      font: bold,
      color: rgb(0.39, 0.45, 0.55),
    });
    const detailValueSize = u(5.9);
    const valueLines = wrapReceiptText(value, regular, detailValueSize, cellWidth - u(8));
    valueLines.slice(0, 2).forEach((lineText, lineIndex) => {
      page.drawText(lineText, {
        x: cellX + u(4),
        y: cellTop - u(15) - lineIndex * u(6.8),
        size: detailValueSize,
        font: regular,
        color: rgb(0, 0, 0),
      });
    });
  });
  const noteLines = wrapReceiptText(
    payment.note || (credit.note ? "" : "-"),
    regular,
    u(5.2),
    innerWidth - u(8),
  ).slice(0, 2);
  if (credit.note)
    noteLines.unshift(...wrapReceiptText(credit.note, regular, u(5.2), innerWidth - u(8)));
  const noteRowHeight = u(17.5 + Math.max(0, noteLines.length - 1) * 5.6);
  const noteRowY = paymentDetailsY - paymentSectionHeight - detailRowHeight * 2 - noteRowHeight;
  page.drawRectangle({
    x: innerX,
    y: noteRowY,
    width: innerWidth,
    height: noteRowHeight,
    borderWidth: 0.35,
    borderColor: rgb(0.55, 0.59, 0.63),
  });
  page.drawText("NOTE", {
    x: innerX + u(4),
    y: noteRowY + noteRowHeight - u(6.5),
    size: u(4.5),
    font: bold,
    color: rgb(0.39, 0.45, 0.55),
  });
  noteLines.forEach((lineText, lineIndex) => {
    page.drawText(lineText, {
      x: innerX + u(4),
      y: noteRowY + noteRowHeight - u(12.5) - lineIndex * u(5.6),
      size: u(5.2),
      font: regular,
    });
  });

  // Keep the footer pinned to the copy's lower edge, as in the approved layout.
  const footerY = y + u(18);
  page.drawText(
    fit(
      template.footerText ||
        "This is a computer generated receipt and does not require any signature.",
      90,
    ),
    {
      x: innerX,
      y: footerY + u(18),
      size: u(5.8),
      font: regular,
    },
  );
  page.drawLine({
    start: { x: innerX, y: footerY + u(11) },
    end: { x: innerX + innerWidth, y: footerY + u(11) },
    thickness: 0.5,
    color: accent,
  });
  page.drawText(ascii(template.signatureLabel || "Authorized Signatory"), {
    x: innerX + innerWidth - u(85),
    y: footerY,
    size: u(6.5),
    font: bold,
    color: accent,
  });

  const bottom = y;
  page.drawRectangle({
    x,
    y: bottom,
    width,
    height: top - bottom,
    borderWidth: 0.75,
    borderColor: accent,
  });
  if (logo && template.showInstitutionLogo) {
    const watermarkEdge = Math.min(u(150), width * 0.35, (top - bottom) * 0.42);
    const watermarkScale = Math.min(watermarkEdge / logo.width, watermarkEdge / logo.height);
    page.drawImage(logo, {
      x: x + (width - logo.width * watermarkScale) / 2,
      y: bottom + (top - bottom - logo.height * watermarkScale) / 2,
      width: logo.width * watermarkScale,
      height: logo.height * watermarkScale,
      opacity: 0.08,
    });
  }
  return { top, bottom };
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
  const titleSize = 7 * scale;
  const titleWidth = bold.widthOfTextAtSize(title, titleSize);
  page.drawText(title, {
    x: x + (width - titleWidth) / 2,
    y: cursor - height + (height - titleSize * 0.72) / 2,
    size: titleSize,
    font: bold,
    color: inverse ? rgb(1, 1, 1) : accent,
  });
  return cursor - height;
}

function drawStudentDetailsTable(
  page: PDFPage,
  rows: string[][],
  x: number,
  top: number,
  width: number,
  regular: PDFFont,
  bold: PDFFont,
  pale: ReturnType<typeof rgb>,
  scale: number,
) {
  const rowHeight = 13 * scale;
  const columnWidths = [0.2, 0.3, 0.2, 0.3].map((ratio) => width * ratio);
  rows.forEach((values, rowIndex) => {
    const rowTop = top - rowHeight * rowIndex;
    let cellX = x;
    values.forEach((value, columnIndex) => {
      const cellWidth = columnWidths[columnIndex] ?? 0;
      page.drawRectangle({
        x: cellX,
        y: rowTop - rowHeight,
        width: cellWidth,
        height: rowHeight,
        borderWidth: 0.35,
        borderColor: rgb(0.55, 0.59, 0.63),
        ...(columnIndex % 2 === 0 ? { color: pale } : {}),
      });
      const font = columnIndex % 2 === 0 ? regular : bold;
      const fontSize = (columnIndex % 2 === 0 ? 5.1 : 5.5) * scale;
      page.drawText(fitTextToWidth(value, font, fontSize, cellWidth - 6 * scale), {
        x: cellX + 3 * scale,
        y: rowTop - rowHeight + 4 * scale,
        size: fontSize,
        font,
      });
      cellX += cellWidth;
    });
  });
}
