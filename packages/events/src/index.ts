export interface DomainEvent<TType extends string = string, TData = unknown> {
  id: string;
  type: TType;
  source: string;
  tenantId: string;
  occurredAt: string;
  correlationId?: string;
  data: TData;
}

export interface EventPublisher {
  publish(event: DomainEvent): Promise<void>;
}

export interface AdmissionConfirmedEventData {
  admissionApplicationId: string;
  admissionNumber: string;
  campusId: string;
  academicYearId: string;
  classId: string;
  sectionId?: string;
  studentName: string;
  dateOfBirth?: string;
  gender?: "MALE" | "FEMALE" | "OTHER";
  phone: string;
  email?: string;
  address?: string;
  parentName?: string;
  parentPhone?: string;
  parentRelation?: string;
  confirmedBy: string;
  confirmedAt: string;
}

export type AdmissionConfirmedEvent = DomainEvent<
  "admissions.admission.confirmed.v1",
  AdmissionConfirmedEventData
>;

export interface StudentEnrolledEventData {
  admissionApplicationId: string;
  studentId: string;
  studentName: string;
  registrationNumber: string;
  enrollmentId: string;
  campusId: string;
  academicYearId: string;
  programId: string;
  classId: string;
  sectionId?: string;
  enrolledAt: string;
  createdBy: string;
}

export type StudentEnrolledEvent = DomainEvent<
  "academics.student.enrolled.v1",
  StudentEnrolledEventData
>;

export interface StudentEnrollmentChangedEventData extends StudentEnrolledEventData {
  previousEnrollmentId: string;
  reason: string;
}

export type StudentEnrollmentChangedEvent = DomainEvent<
  "academics.student.enrollment-changed.v1",
  StudentEnrollmentChangedEventData
>;

export interface StudentProfileUpdatedEventData {
  studentId: string;
  studentName: string;
  updatedAt: string;
  admissionNumber?: string;
  registrationNumber?: string;
  dateOfBirth?: string | null;
  gender?: "MALE" | "FEMALE" | "OTHER" | null;
  phone?: string;
  email?: string | null;
  address?: string | null;
  guardian?: {
    name: string | null;
    phone: string | null;
    relation: string | null;
  };
}

export type StudentIdentitySnapshot = Pick<
  StudentProfileUpdatedEventData,
  "studentId" | "studentName"
> & { registrationNumber?: string };

export type StudentProfileUpdatedEvent = DomainEvent<
  "academics.student.profile-updated.v1",
  StudentProfileUpdatedEventData
>;

export class InMemoryEventPublisher implements EventPublisher {
  readonly events: DomainEvent[] = [];

  async publish(event: DomainEvent): Promise<void> {
    this.events.push(structuredClone(event));
  }
}
export interface EventBridgePublisherOptions {
  eventBusName: string;
  region?: string;
  source?: string;
}
export class EventBridgeEventPublisher implements EventPublisher {
  constructor(private readonly options: EventBridgePublisherOptions) {}

  async publish(event: DomainEvent) {
    const { EventBridgeClient, PutEventsCommand } = await import("@aws-sdk/client-eventbridge");
    const client = new EventBridgeClient(
      this.options.region ? { region: this.options.region } : {},
    ) as unknown as {
      send(command: unknown): Promise<{
        FailedEntryCount?: number;
        Entries?: Array<{ ErrorMessage?: string }>;
      }>;
    };
    const result = await client.send(
      new PutEventsCommand({
        Entries: [
          {
            EventBusName: this.options.eventBusName,
            Source: this.options.source ?? event.source,
            DetailType: event.type,
            Time: new Date(event.occurredAt),
            Detail: JSON.stringify(event),
          },
        ],
      }),
    );
    if ((result.FailedEntryCount ?? 0) > 0)
      throw new Error(result.Entries?.[0]?.ErrorMessage ?? "EventBridge rejected the domain event");
  }
}
export function createRuntimeEventPublisher(source: string): EventPublisher {
  const env =
      (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process
        ?.env ?? {},
    eventBusName = env.EVENT_BUS_NAME?.trim();
  if (!eventBusName) throw new Error("EVENT_BUS_NAME is required");
  return new EventBridgeEventPublisher({
    eventBusName,
    source,
    ...(env.AWS_REGION ? { region: env.AWS_REGION } : {}),
  });
}

type NoticeRecord = {
  id: string;
  tenantId: string;
  campusId: string;
  academicYearId: string;
};
export type ParentNoticeEvent = DomainEvent<
  | "finance.payment.recorded.v1"
  | "academics.attendance.submitted.v1"
  | "academics.attendance.corrected.v1",
  {
    recordId: string;
    campusId: string;
    academicYearId: string;
    day: string;
    correctionVersion?: number;
  }
>;

// Only publish after the business write is committed. A messaging outage must not
// turn a successful payment or submitted attendance into an apparent failure.
export async function publishParentNotice(
  type: ParentNoticeEvent["type"],
  record: NoticeRecord & { version?: number },
  day: string,
  occurredAt: string,
  publisher?: EventPublisher,
) {
  const env = (globalThis as unknown as { process?: { env?: Record<string, string> } }).process
    ?.env;
  if (!publisher && env?.PARENT_NOTICES_ENABLED !== "true") return;
  const source = type === "finance.payment.recorded.v1" ? "erp.finance" : "erp.academics";
  const { id: recordId, tenantId, campusId, academicYearId } = record;
  const revision = type === "academics.attendance.corrected.v1" ? record.version : undefined;
  const event: ParentNoticeEvent = {
    id: type + ":" + recordId + (revision ? ":" + revision : ""),
    source,
    type,
    tenantId,
    occurredAt,
    data: {
      recordId,
      campusId,
      academicYearId,
      day,
      ...(revision ? { correctionVersion: revision } : {}),
    },
  };
  try {
    await (publisher ?? createRuntimeEventPublisher(source)).publish(event);
  } catch {
    console.error("Could not publish parent notification", event.id);
  }
}
