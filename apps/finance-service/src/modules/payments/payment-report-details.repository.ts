import { internalServiceInvoker } from "@school-erp/service-client";
import type { FeeOrderRepository } from "../fee-orders/fee-orders.repository";
import { feeOrderRepository } from "../fee-orders/fee-orders.repository";
import type { PaymentRecord } from "./payments.model";

export interface PaymentReportDetails {
  classSection?: string;
  collectedByName?: string;
}

interface ClassSectionName {
  classId: string;
  sectionId?: string;
  className?: string;
  sectionName?: string;
}

function runtimeEnv() {
  return (
    (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env ?? {}
  );
}

function requiredFunction(name: string) {
  const value = runtimeEnv()[name]?.trim();
  if (!value) throw new Error(name + " is not configured");
  return value;
}

function batches<T>(items: T[], size: number) {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size)
    result.push(items.slice(index, index + size));
  return result;
}

function classSectionKey(classId: string, sectionId?: string) {
  return classId + "::" + (sectionId ?? "");
}

export async function loadPaymentReportDetails(
  tenantId: string,
  payments: PaymentRecord[],
  orderRepository?: FeeOrderRepository,
): Promise<Record<string, PaymentReportDetails>> {
  const orders = await (orderRepository ?? feeOrderRepository());
  const orderIds = [
    ...new Set(payments.flatMap((payment) => payment.allocations.map((item) => item.feeOrderId))),
  ];
  const orderRecords = new Map<string, Awaited<ReturnType<FeeOrderRepository["getById"]>>>();
  for (const batch of batches(orderIds, 20)) {
    const records = await Promise.all(batch.map((id) => orders.getById(tenantId, id)));
    batch.forEach((id, index) => orderRecords.set(id, records[index] ?? null));
  }

  const references = new Map<string, { classId: string; sectionId?: string }>();
  for (const order of orderRecords.values()) {
    if (!order) continue;
    const sectionId = order.sectionId;
    references.set(classSectionKey(order.classId, sectionId), {
      classId: order.classId,
      ...(sectionId ? { sectionId } : {}),
    });
  }
  const principalIds = [...new Set(payments.map((payment) => payment.collectedBy).filter(Boolean))];
  const invoker = internalServiceInvoker();
  const classNames: ClassSectionName[] = [];
  const collectorNames: Record<string, string | null> = {};

  await Promise.all([
    ...batches([...references.values()], 100).map(async (entries) => {
      const resolved = await invoker.invoke<
        { tenantId: string; entries: typeof entries },
        ClassSectionName[]
      >(requiredFunction("ACADEMICS_FUNCTION_NAME"), {
        operation: "GET_FINANCE_CLASS_SECTION_NAMES",
        payload: { tenantId, entries },
      });
      classNames.push(...resolved);
    }),
    ...batches(principalIds, 100).map(async (ids) => {
      const resolved = await invoker.invoke<
        { tenantId: string; principalIds: string[] },
        Record<string, string | null>
      >(requiredFunction("IDENTITY_FUNCTION_NAME"), {
        operation: "GET_PRINCIPAL_DISPLAY_NAMES",
        payload: { tenantId, principalIds: ids },
      });
      Object.assign(collectorNames, resolved);
    }),
  ]);

  const classNameByKey = new Map(
    classNames.map((item) => [classSectionKey(item.classId, item.sectionId), item]),
  );
  return Object.fromEntries(
    payments.map((payment) => {
      const classSections = [
        ...new Set(
          payment.allocations.flatMap((allocation) => {
            const order = orderRecords.get(allocation.feeOrderId);
            if (!order) return [];
            const names = classNameByKey.get(classSectionKey(order.classId, order.sectionId));
            if (!names?.className && !names?.sectionName) return [];
            return [[names.className, names.sectionName].filter(Boolean).join(" · ")];
          }),
        ),
      ];
      const collector = collectorNames[payment.collectedBy]?.trim();
      return [
        payment.id,
        {
          ...(classSections.length ? { classSection: classSections.join(", ") } : {}),
          ...(collector ? { collectedByName: collector } : {}),
        },
      ];
    }),
  );
}
