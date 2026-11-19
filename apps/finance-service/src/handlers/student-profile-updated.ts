import type { StudentProfileUpdatedEvent } from "@school-erp/events";
import { synchronizeStudentName } from "../modules/student-profile-sync/student-profile-sync.service";
import { hydrateFinanceRuntimeConfig } from "./runtime-config";

interface EventBridgeEnvelope {
  detail: StudentProfileUpdatedEvent;
}

export async function handler(event: EventBridgeEnvelope): Promise<void> {
  await hydrateFinanceRuntimeConfig();
  const domainEvent = event.detail;
  if (
    domainEvent.type !== "academics.student.profile-updated.v1" ||
    domainEvent.source !== "erp.academics"
  )
    throw new Error("unsupported student profile event");
  const { studentId, studentName } = domainEvent.data;
  if (!studentId.trim() || !studentName.trim())
    throw new Error("student profile event is missing student identity fields");
  await synchronizeStudentName(domainEvent.tenantId, studentId, studentName.trim());
}
