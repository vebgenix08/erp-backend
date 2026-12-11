import type { EmployeeRecord } from "./employees.model";
export function toEmployeeView(record: EmployeeRecord) {
  return {
    ...record,
    joiningDate: record.joiningDate.toISOString(),
    dateOfBirth: record.dateOfBirth?.toISOString().slice(0, 10),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    lastInviteAttemptAt: record.lastInviteAttemptAt?.toISOString(),
    invitedAt: record.invitedAt?.toISOString(),
    endedAt: record.endedAt?.toISOString(),
  };
}
