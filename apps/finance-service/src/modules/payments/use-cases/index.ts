import type { RequestContext } from "@school-erp/api";
import type { Permission } from "@school-erp/auth";
import { BadRequestError, NotFoundError } from "@school-erp/errors";
import { toPaymentView, toReceiptView } from "../payments.mapper";
import { paymentPermissions } from "../payments.permissions";
import type { PaymentDependencies } from "../payments.shared";
import { actorId, repository, requirePermission, tenantId } from "../payments.shared";
import { validateCollectPayment, validatePaymentFilter } from "../payments.validator";
import {
  defaultReceiptTemplate,
  receiptTemplateRepository,
} from "../../receipt-template/receipt-template.repository";
import { feeOrderRepository } from "../../fee-orders/fee-orders.repository";
import { getReceiptBranding } from "../receipt-branding.repository";
import {
  loadPaymentReportDetails,
  type PaymentReportDetails,
} from "../payment-report-details.repository";
import { renderReceiptPdf, type ReceiptPageLayout } from "../receipt-pdf.renderer";
import type { ReceiptDocument } from "../payments.model";

async function loadReceipt(paymentId: string, context: RequestContext, deps?: PaymentDependencies) {
  requirePermission(context, paymentPermissions.readReceipt as Permission);
  const tenant = tenantId(context);
  const payment = await (await repository(deps)).getById(tenant, paymentId.trim());
  if (!payment) throw new NotFoundError("receipt was not found");
  const [templates, orders] = await Promise.all([
    deps?.receiptTemplateRepository ?? receiptTemplateRepository(),
    deps?.feeOrderRepository ?? feeOrderRepository(),
  ]);
  const [template, receiptOrders] = await Promise.all([
    templates.get(tenant),
    Promise.all(
      payment.allocations.map((allocation) => orders.getById(tenant, allocation.feeOrderId)),
    ).then((records) => records.filter((order) => order !== null)),
  ]);
  const firstOrder = receiptOrders[0];
  const branding = await (deps?.receiptBranding ??
    getReceiptBranding(
      tenant,
      payment.campusId,
      payment.academicYearId,
      firstOrder?.classId,
      firstOrder?.sectionId,
      payment.studentId,
      payment.collectedBy,
    ));
  return { payment, template: template ?? defaultReceiptTemplate(tenant), receiptOrders, branding };
}

export async function collectPayment(
  input: unknown,
  context: RequestContext,
  deps?: PaymentDependencies,
) {
  requirePermission(context, paymentPermissions.collect as Permission);
  const validated = validateCollectPayment(input);
  if (validated.method === "ONLINE")
    throw new BadRequestError("online payments must be completed through Razorpay Checkout");
  return toPaymentView(
    await (await repository(deps)).collect(tenantId(context), actorId(context), validated),
  );
}
export async function getReceipt(
  paymentId: string,
  context: RequestContext,
  deps?: PaymentDependencies,
) {
  const source = await loadReceipt(paymentId, context, deps);
  return toReceiptView(source.payment, source.template, source.receiptOrders, source.branding);
}
export async function getReceiptDocument(
  paymentId: string,
  context: RequestContext,
  deps?: PaymentDependencies,
  copyMode: "STUDENT" | "BOTH" = "STUDENT",
  pageLayout: ReceiptPageLayout = "SHEET",
): Promise<ReceiptDocument> {
  const source = await loadReceipt(paymentId, context, deps);
  return {
    bytes: await renderReceiptPdf({
      payment: source.payment,
      template: source.template,
      orders: source.receiptOrders,
      branding: source.branding,
      copyMode,
      pageLayout,
    }),
    contentType: "application/pdf",
    fileName: `${source.payment.receiptNumber.replace(/[^A-Za-z0-9_-]/g, "-")}.pdf`,
  };
}
export async function listPayments(
  filter: unknown,
  context: RequestContext,
  deps?: PaymentDependencies,
) {
  requirePermission(context, paymentPermissions.read as Permission);
  return (
    await (await repository(deps)).list(tenantId(context), validatePaymentFilter(filter))
  ).map(toPaymentView);
}

export async function listPaymentPage(
  filter: unknown,
  context: RequestContext,
  deps?: PaymentDependencies,
): Promise<{
  items: Array<ReturnType<typeof toPaymentView> & PaymentReportDetails>;
  total: number;
  limit: number;
  offset: number;
}> {
  requirePermission(context, paymentPermissions.read as Permission);
  const tenant = tenantId(context);
  const validatedFilter = validatePaymentFilter(filter);
  const page = await (await repository(deps)).listPage(tenant, validatedFilter);
  if (!validatedFilter.includeReportDetails || !page.items.length)
    return { ...page, items: page.items.map(toPaymentView) };
  const details = await (deps?.paymentReportDetails
    ? deps.paymentReportDetails(tenant, page.items)
    : loadPaymentReportDetails(
        tenant,
        page.items,
        deps?.feeOrderRepository ? await deps.feeOrderRepository : undefined,
      ));
  return {
    ...page,
    items: page.items.map((payment) => ({
      ...toPaymentView(payment),
      ...details[payment.id],
    })),
  };
}
