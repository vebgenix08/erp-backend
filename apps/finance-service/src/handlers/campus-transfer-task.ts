import { feeOrderRepository } from "../modules/fee-orders/fee-orders.repository";
import {
  annualFeeSetup,
  generateFeeOrderFromEnrollment,
  unresolvedTransferCharges,
} from "../modules/fee-orders/fee-orders.service";
import { synchronizeStudentIdentity } from "../modules/student-profile-sync/student-profile-sync.service";
import { hydrateFinanceRuntimeConfig } from "./runtime-config";

interface Location {
  campusId: string;
  academicYearId: string;
  programId: string;
  classId: string;
  sectionId?: string;
  enrollmentId: string;
}
interface Event {
  operation: "ASSESS_AND_APPLY" | "COMPENSATE";
  id: string;
  tenantId: string;
  studentId: string;
  studentName: string;
  admissionApplicationId: string;
  registrationNumber: string;
  source: Location;
  target: Location;
  requestedBy: string;
  financeApproved?: boolean;
}

export async function handler(event: Event) {
  await hydrateFinanceRuntimeConfig();
  const repository = await feeOrderRepository();
  const orders = await repository.list(event.tenantId, {
    studentId: event.studentId,
    academicYearId: event.target.academicYearId,
  });
  if (event.operation === "COMPENSATE") {
    const destination = orders.find(
      (item) =>
        item.transferId === event.id &&
        item.campusId === event.target.campusId &&
        item.enrollmentId === event.target.enrollmentId,
    );
    if (destination && destination.status !== "CANCELLED") {
      if (
        destination.paidMinor ||
        !(await repository.replace(
          event.tenantId,
          {
            ...destination,
            status: "CANCELLED",
            balanceMinor: 0,
            updatedAt: new Date(),
          },
          destination,
        ))
      )
        throw new Error("Destination order has changed. Review the payment before rollback.");
    }
    const source = orders.find(
      (item) =>
        item.transferId === event.id &&
        item.campusId === event.source.campusId &&
        item.closureReason === "CAMPUS_TRANSFER",
    );
    if (source) {
      const {
        closedBalanceMinor: _closedBalance,
        closureReason: _closureReason,
        closedAt: _closedAt,
        transferId: _transferId,
        ...restored
      } = source;
      const balance =
        source.closedBalanceMinor ??
        Math.max(0, source.totalMinor - source.paidMinor - (source.transferCreditMinor ?? 0));
      if (
        !(await repository.replace(
          event.tenantId,
          {
            ...restored,
            status: balance === 0 ? "PAID" : source.paidMinor === 0 ? "OPEN" : "PARTIALLY_PAID",
            balanceMinor: balance,
            updatedAt: new Date(),
          },
          source,
        ))
      )
        throw new Error("Source order changed during rollback.");
    }
    return { transferId: event.id, tenantId: event.tenantId, compensated: true };
  }
  // Approval requests a fresh assessment. It cannot settle a debt.
  const hold = unresolvedTransferCharges(orders, event.source.campusId);
  if (hold) return { transferId: event.id, tenantId: event.tenantId, ...hold };
  try {
    const source = orders.find(
      (item) =>
        item.campusId === event.source.campusId &&
        (item.sourceType ?? "ANNUAL") === "ANNUAL" &&
        (item.status !== "CLOSED" || item.transferId === event.id) &&
        item.status !== "CANCELLED",
    );
    const destination = {
      transferId: event.id,
      admissionApplicationId: event.admissionApplicationId,
      studentId: event.studentId,
      studentName: event.studentName,
      registrationNumber: event.registrationNumber,
      enrollmentId: event.target.enrollmentId,
      campusId: event.target.campusId,
      academicYearId: event.target.academicYearId,
      programId: event.target.programId,
      classId: event.target.classId,
      ...(event.target.sectionId ? { sectionId: event.target.sectionId } : {}),
      enrolledAt: new Date().toISOString(),
      createdBy: event.requestedBy,
    };
    const activeAnnual = orders.filter(
      (row) =>
        (row.sourceType ?? "ANNUAL") === "ANNUAL" && !["CANCELLED", "CLOSED"].includes(row.status),
    );
    const alreadyApplied = activeAnnual.find(
      (row) => row.enrollmentId === event.target.enrollmentId && row.transferId === event.id,
    );
    if (activeAnnual.length > 1 || (activeAnnual.length && !source && !alreadyApplied))
      return {
        transferId: event.id,
        tenantId: event.tenantId,
        requiresReview: true,
        warning: "Resolve conflicting annual orders before transferring this student.",
        assessment: { conflictingOrders: true },
      };
    const credit = (source?.paidMinor ?? 0) + (source?.transferCreditMinor ?? 0);
    if (!alreadyApplied && credit > 0 && !event.financeApproved) {
      const { structure } = await annualFeeSetup(event.tenantId, destination);
      return {
        transferId: event.id,
        tenantId: event.tenantId,
        requiresReview: true,
        warning:
          "Check the annual fee credit before moving the student. Record any excess separately with Finance.",
        assessment: {
          sourceTotalMinor: source?.totalMinor,
          sourcePaidMinor: source?.paidMinor,
          sourceClosedBalanceMinor: source?.balanceMinor,
          destinationTotalMinor: structure.totalAmountMinor,
          transferCreditMinor: Math.min(credit, structure.totalAmountMinor),
          destinationBalanceMinor: Math.max(0, structure.totalAmountMinor - credit),
          residualTransferCreditMinor: Math.max(0, credit - structure.totalAmountMinor),
        },
      };
    }
    const order = await generateFeeOrderFromEnrollment(destination, event.tenantId);
    await synchronizeStudentIdentity(event.tenantId, {
      studentId: event.studentId,
      studentName: event.studentName,
      registrationNumber: event.registrationNumber,
    });
    return {
      transferId: event.id,
      tenantId: event.tenantId,
      requiresReview: false,
      assessment: {
        sourceOrderId: source?.id,
        sourceTotalMinor: source?.totalMinor ?? 0,
        sourcePaidMinor: source?.paidMinor ?? 0,
        sourceClosedBalanceMinor: source?.closedBalanceMinor ?? source?.balanceMinor ?? 0,
        destinationOrderId: order.id,
        destinationTotalMinor: order.totalMinor,
        transferCreditMinor: order.transferCreditMinor ?? 0,
        destinationBalanceMinor: order.balanceMinor,
        residualTransferCreditMinor: order.residualTransferCreditMinor ?? 0,
      },
    };
  } catch (error) {
    if (
      error instanceof Error &&
      /no active fee mapping|fee mapping references inactive configuration|multiple active fee mappings/.test(
        error.message,
      )
    ) {
      return {
        transferId: event.id,
        tenantId: event.tenantId,
        requiresReview: true,
        warning:
          "Set up one active fee mapping for the destination class before rechecking the transfer.",
        assessment: { destinationMapping: "MISSING" },
      };
    }
    throw error;
  }
}
