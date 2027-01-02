import { loadSubjectReferences } from "../planning-store/subject-references";
import { portalPlacement, type PortalYear } from "./portal-placement";
import type { DegreePlacement } from "../degree/degree.service";
import { enrichAcademicResults } from "../examinations/academic-record";
import { paperComponentNames } from "../examinations/paper-components";
import type {
  ExaminationResultRecord,
  ExaminationResultRunRecord,
} from "../examinations/examination-results.model";
import { institutionDate } from "../examinations/examinations-date";
import {
  teacherEngagementRepository,
  type TeacherEngagementRepository,
} from "../teacher-engagement/teacher-engagement.repository";
import type { CourseworkSubmissionRecord } from "../teacher-engagement/teacher-engagement.model";
import { ConflictError, NotFoundError, ValidationError } from "@school-erp/errors";
import { classRepository, type ClassRepository } from "../classes/classes.repository";
import { programRepository, type ProgramRepository } from "../programs/programs.repository";
import { sectionRepository, type SectionRepository } from "../sections/sections.repository";
import { planningStore, type PlanningStore } from "../planning-store/planning-store.repository";
import { studentRepository, type StudentRepository } from "../students/students.repository";
import type { PlanningDocument } from "../planning-store/planning-store.repository";

export interface StudentPortalContextDependencies {
  academicYears?: readonly PortalYear[];
  loadAcademicYears?: (tenantId: string) => Promise<readonly PortalYear[]>;
  students?: StudentRepository;
  classes?: ClassRepository;
  sections?: SectionRepository;
  programs?: ProgramRepository;
  store?: PlanningStore;
  engagement?: TeacherEngagementRepository;
}

function attendanceRows(value: unknown) {
  return Array.isArray(value) ? (value as Array<Record<string, unknown>>) : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(text).filter(Boolean) : [];
}

function dateOnly(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return typeof value === "string" ? value.slice(0, 10) : "";
}

function validDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`));
}

function validDateTime(value: unknown): value is string {
  return typeof value === "string" && Boolean(value.trim()) && !Number.isNaN(Date.parse(value));
}

function subjectName(
  offering: PlanningDocument | undefined,
  components: PlanningDocument[],
  curricula: PlanningDocument[],
  catalogue: PlanningDocument[],
): string {
  if (!offering) return "Subject";
  const component = components.find((item) => item.id === offering.subjectComponentId);
  const curriculumSubjectId = text(offering.curriculumSubjectId ?? component?.curriculumSubjectId);
  const curriculum = curricula.find((item) => item.id === curriculumSubjectId);
  const catalogueItem = catalogue.find((item) => item.id === curriculum?.subjectCatalogueId);
  return (
    text(offering.subjectName) ||
    text(component?.name) ||
    text(curriculum?.name) ||
    text(catalogueItem?.name) ||
    "Subject"
  );
}

function practiceScope(
  enrollment: { classId: string; sectionId?: string },
  allOfferings: PlanningDocument[],
  batches: PlanningDocument[],
  choices: PlanningDocument[],
) {
  const batchIds = new Set(
    batches
      .filter((item) => item.status === "ACTIVE")
      .map((item) => text(item.subjectBatchId))
      .filter(Boolean),
  );
  const chosenOfferingIds = new Set(
    choices
      .filter((item) => item.status === "ACTIVE")
      .map((item) => text(item.subjectOfferingId))
      .filter(Boolean),
  );
  const offerings = allOfferings.filter((item) => {
    if (item.status !== "ACTIVE") return false;
    if (enrollment.sectionId && item.sectionId === enrollment.sectionId) return true;
    if (item.subjectBatchId && batchIds.has(text(item.subjectBatchId))) return true;
    if (chosenOfferingIds.has(text(item.id))) return true;
    const classId = text(item.classId ?? item.academicLevelId);
    return !item.sectionId && !item.subjectBatchId && classId === enrollment.classId;
  });
  const offeringIds = new Set(offerings.map((item) => text(item.id)).filter(Boolean));

  return { batchIds, offerings, offeringIds };
}
async function academicPortalData(
  tenantId: string,
  studentId: string,
  enrollment: {
    campusId: string;
    academicYearId: string;
    degree?: DegreePlacement;
    programId: string;
    classId: string;
    sectionId?: string;
  },
  store: PlanningStore,
) {
  const [versions, allOfferings, batches, choices, events, resources, updates] = await Promise.all([
    store.list("timetable_versions", tenantId, {
      campusId: enrollment.campusId,
      academicYearId: enrollment.academicYearId,
      status: "PUBLISHED",
    }),
    store.list("subject_offerings", tenantId, {
      campusId: enrollment.campusId,
      academicYearId: enrollment.academicYearId,
      status: "ACTIVE",
    }),
    store.list("subject_batch_memberships", tenantId, { studentId }),
    store.list("student_subject_choices", tenantId, { studentId }),
    store.list("examination_events", tenantId, {
      campusId: enrollment.campusId,
      academicYearId: enrollment.academicYearId,
      status: {
        $in: [
          "PUBLISHED",
          "IN_PROGRESS",
          "EVALUATION_PENDING",
          "RESULTS_APPROVED",
          "RESULTS_PUBLISHED",
          "CLOSED",
        ],
      },
    }),
    store.list("teacher_resources", tenantId, {
      campusId: enrollment.campusId,
      academicYearId: enrollment.academicYearId,
      status: "ACTIVE",
    }),
    store.list("daily_student_updates", tenantId, {
      campusId: enrollment.campusId,
      academicYearId: enrollment.academicYearId,
      status: "PUBLISHED",
      audience: "STUDENTS_AND_PARENTS",
    }),
  ]);

  const { batchIds, offerings, offeringIds } = practiceScope(
    enrollment,
    allOfferings,
    batches,
    choices,
  );
  // Only offerings visible to this enrolment need label resolution.
  const {
    components,
    curriculumSubjects: curricula,
    subjectCatalogue: catalogue,
  } = await loadSubjectReferences(
    store,
    tenantId,
    offerings.filter((item) => !text(item.subjectName)),
  );
  const readTimetable = async () => {
    const versionCandidates = versions
      .filter((version) => {
        if (version.status !== "PUBLISHED") return false;
        if (enrollment.degree) {
          if (version.sectionId) return version.sectionId === enrollment.sectionId;
          const classId = text(version.classId ?? version.academicLevelId);
          if (classId) return classId === enrollment.classId;
        }
        if (enrollment.sectionId && version.sectionId === enrollment.sectionId) return true;
        if (
          text(version.classId ?? version.academicLevelId) === enrollment.classId ||
          text(version.programId) === enrollment.programId
        )
          return true;
        return false;
      })
      .sort((left, right) => {
        if (enrollment.degree) {
          const rank = (v: PlanningDocument) =>
            v.sectionId ? 2 : v.classId || v.academicLevelId ? 1 : 0;
          if (rank(left) !== rank(right)) return rank(right) - rank(left);
        }
        const leftSection = left.sectionId === enrollment.sectionId ? 1 : 0;
        const rightSection = right.sectionId === enrollment.sectionId ? 1 : 0;
        return (
          rightSection - leftSection ||
          Number(right.versionNumber ?? 0) - Number(left.versionNumber ?? 0)
        );
      });
    const timetableVersion = versionCandidates[0];
    let timetable: Array<Record<string, unknown>> = [];
    if (timetableVersion) {
      const [entries, slots, rooms] = await Promise.all([
        store.list("timetable_entries", tenantId, {
          timetableVersionId: timetableVersion.id,
          status: "ACTIVE",
        }),
        store.list("timetable_period_slots", tenantId, {
          periodSetId: timetableVersion.periodSetId,
          status: "ACTIVE",
        }),
        store.list("rooms", tenantId, { campusId: enrollment.campusId, status: "ACTIVE" }),
      ]);
      const slotById = new Map(slots.map((slot) => [text(slot.id), slot]));
      const roomById = new Map(rooms.map((room) => [text(room.id), room]));
      const offeringById = new Map(offerings.map((offering) => [text(offering.id), offering]));
      const batchIdsForStudent = new Set([
        ...batchIds,
        ...choices.map((item) => text(item.subjectBatchId)).filter(Boolean),
      ]);
      const dayOrder = [
        "MONDAY",
        "TUESDAY",
        "WEDNESDAY",
        "THURSDAY",
        "FRIDAY",
        "SATURDAY",
        "SUNDAY",
      ];
      timetable = entries
        .filter((entry) => {
          if (entry.status !== "ACTIVE") return false;
          const exactSection = Boolean(
            enrollment.sectionId && entry.sectionId === enrollment.sectionId,
          );
          if (entry.sectionId && !exactSection) return false;
          if (entry.subjectBatchId && !batchIdsForStudent.has(text(entry.subjectBatchId)))
            return false;
          if (entry.teachingGroupId) return false;
          if (
            entry.subjectOfferingId &&
            !offeringIds.has(text(entry.subjectOfferingId)) &&
            !exactSection
          )
            return false;
          if (!entry.subjectOfferingId && !exactSection) return false;
          return true;
        })
        .flatMap((entry) => {
          const periodSlots = strings(entry.periodSlotIds)
            .map((id) => slotById.get(id))
            .filter((slot): slot is PlanningDocument => Boolean(slot))
            .sort((left, right) => Number(left.sequence ?? 0) - Number(right.sequence ?? 0));
          if (!periodSlots.length) return [];
          const offering = offeringById.get(text(entry.subjectOfferingId));
          const room = roomById.get(text(entry.roomId));
          return [
            {
              dayOfWeek: text(entry.dayOfWeek),
              startTime: text(periodSlots[0]?.startTime),
              endTime: text(periodSlots.at(-1)?.endTime),
              subjectName: subjectName(offering, components, curricula, catalogue),
              ...(text(room?.name) ? { roomName: text(room?.name) } : {}),
            },
          ];
        })
        .sort(
          (left, right) =>
            dayOrder.indexOf(String(left.dayOfWeek)) - dayOrder.indexOf(String(right.dayOfWeek)) ||
            String(left.startTime).localeCompare(String(right.startTime)),
        );
    }
    return timetable;
  };

  const readExams = async () => {
    const visibleEvents = events
      .filter((event) => {
        if (
          ![
            "PUBLISHED",
            "IN_PROGRESS",
            "EVALUATION_PENDING",
            "RESULTS_APPROVED",
            "RESULTS_PUBLISHED",
            "CLOSED",
          ].includes(text(event.status))
        )
          return false;
        if (!validDate(dateOnly(event.startDate)) || !validDate(dateOnly(event.endDate)))
          return false;
        const classIds = strings(event.classIds);
        const programIds = strings(event.programIds);
        return classIds.length
          ? classIds.includes(enrollment.classId)
          : programIds.includes(enrollment.programId);
      })
      .sort((left, right) => text(left.startDate).localeCompare(text(right.startDate)));
    const schemeIds = [
      ...new Set(visibleEvents.map((event) => text(event.examinationSchemeId)).filter(Boolean)),
    ];
    const eventIds = visibleEvents.map((e) => e.id);
    const [publishedRuns, studentResults, schemes, rosters, candidates] =
      visibleEvents.length || enrollment.degree
        ? await Promise.all([
            store.list("examination_result_runs", tenantId, {
              campusId: enrollment.campusId,
              ...(!enrollment.degree ? { academicYearId: enrollment.academicYearId } : {}),
              status: "PUBLISHED",
            }),
            store.list("examination_results", tenantId, { studentId }),
            schemeIds.length
              ? store.list("examination_schemes", tenantId, {
                  campusId: enrollment.campusId,
                  academicYearId: enrollment.academicYearId,
                  id: { $in: schemeIds },
                })
              : [],
            store.list("examination_rosters", tenantId, {
              eventId: { $in: eventIds },
              status: { $in: ["FROZEN", "AMENDED"] },
            }),
            store.list("examination_candidates", tenantId, {
              eventId: { $in: eventIds },
              studentId,
              status: "ACTIVE",
            }),
          ])
        : [[], [], [], [], []];
    const registered = new Set(
      candidates
        .filter((c) => c.studentId === studentId && c.status === "ACTIVE")
        .map((c) => c.eventId),
    );
    const frozen = new Set(rosters.map((r) => r.eventId));
    const componentName = paperComponentNames(
      schemes,
      enrollment.campusId,
      enrollment.academicYearId,
    );
    const resultRunByEvent = new Map<string, PlanningDocument>();
    for (const run of publishedRuns) {
      if (run.status !== "PUBLISHED") continue;
      const eventId = text(run.eventId);
      const current = resultRunByEvent.get(eventId);
      if (!current || Number(run.resultVersion ?? 0) > Number(current.resultVersion ?? 0))
        resultRunByEvent.set(eventId, run);
    }
    // Only a matching paper belongs on the learner's schedule. Keep published
    // results independent of the current list of offerings and sections.
    const examinations = visibleEvents
      .filter((event) => !frozen.has(event.id) || registered.has(event.id))
      .map((event) => ({
        name: text(event.name) || "Examination",
        mode: text(event.mode),
        status: text(event.status),
        startDate: dateOnly(event.startDate),
        endDate: dateOnly(event.endDate),
        papers: attendanceRows(event.papers)
          .filter(
            (paper) => !paper.subjectOfferingId || offeringIds.has(text(paper.subjectOfferingId)),
          )
          .filter((paper) => validDate(dateOnly(paper.examDate)))
          .map((paper) => ({
            componentName: componentName(event.examinationSchemeId, paper.schemeComponentId),
            subjectName:
              text(paper.subjectName) ||
              subjectName(
                offerings.find((item) => item.id === paper.subjectOfferingId),
                components,
                curricula,
                catalogue,
              ),
            date: dateOnly(paper.examDate),
            startTime: text(paper.startTime),
            durationMinutes: Number(paper.durationMinutes ?? 0),
            maximumMarks: Number(paper.maximumMarks ?? 0),
          })),
      }))
      .filter((event) => event.papers.length > 0);
    // Read released results for this learner across prior placements. Do not add old events to the current timetable.
    const pastIds = enrollment.degree
      ? [
          ...new Set(
            studentResults
              .filter(
                (r) =>
                  r.studentId === studentId &&
                  resultRunByEvent.get(text(r.eventId))?.id === r.runId &&
                  !eventIds.includes(text(r.eventId)),
              )
              .map((r) => text(r.eventId)),
          ),
        ]
      : [];
    const past = pastIds.length
      ? await store.list("examination_events", tenantId, {
          campusId: enrollment.campusId,
          id: { $in: pastIds },
          status: { $in: ["RESULTS_PUBLISHED", "CLOSED"] },
        })
      : [];
    const resultEvents = [...visibleEvents, ...past];
    const published = studentResults.filter(
      (r) =>
        resultRunByEvent.get(text(r.eventId))?.id === r.runId &&
        r.studentId === studentId &&
        (!enrollment.degree || !r.programId || r.programId === enrollment.programId) &&
        resultEvents.some((event) => event.id === r.eventId),
    );
    const enriched = await enrichAcademicResults(
      store,
      tenantId,
      enrollment.campusId,
      published as unknown as ExaminationResultRecord[],
      publishedRuns as unknown as ExaminationResultRunRecord[],
      studentResults,
    );
    // Use the frozen candidate placement even when the student has moved to a different year.
    const gradedCandidates =
      enrollment.degree && enriched.length
        ? await store.list("examination_candidates", tenantId, {
            studentId,
            id: { $in: enriched.map((r) => r.candidateId) },
          })
        : [];
    const [recordClasses, recordSections, degreeBatches] = gradedCandidates.length
      ? await Promise.all([
          store.list("academics_classes", tenantId, {
            id: { $in: gradedCandidates.map((c) => c.classId) },
          }),
          store.list("academics_sections", tenantId, {
            id: { $in: gradedCandidates.map((c) => c.sectionId).filter(Boolean) },
          }),
          store.list("degree_batches", tenantId, { programId: enrollment.programId }),
        ])
      : [[], [], []];
    const results = resultEvents.flatMap((event) => {
      const run = resultRunByEvent.get(text(event.id));
      if (!run || !validDateTime(run.publishedAt)) return [];
      const result = enriched.find(
        (row) => row.eventId === event.id && row.runId === run.id && row.studentId === studentId,
      );
      if (!result) return [];
      const candidate = gradedCandidates.find(
        (c) => c.id === result.candidateId && c.studentId === studentId,
      );
      const batch = candidate
        ? degreeBatches.find((b) =>
            attendanceRows(b.semesters).some(
              (t) =>
                t.classId === candidate.classId && t.academicYearId === candidate.academicYearId,
            ),
          )
        : undefined;
      const term = attendanceRows(batch?.semesters).find(
        (t) => t.classId === candidate?.classId && t.academicYearId === candidate?.academicYearId,
      );
      const year = Number(batch?.admissionYear) + Number(term?.studyYear) - 1;
      return [
        {
          ...(candidate
            ? {
                className: recordClasses.find((c) => c.id === candidate.classId)?.name ?? null,
                sectionName: recordSections.find((c) => c.id === candidate.sectionId)?.name ?? null,
                rollNumber: result.rollNumber ?? null,
                ...(term
                  ? { academicYear: year + "-" + (year + 1), semesterNumber: term.semesterNumber }
                  : {}),
              }
            : {}),
          examinationName: text(event.name) || "Examination",
          publishedAt: text(run.publishedAt),
          resultVersion: Number(run.resultVersion) || null,
          cumulativeGradePointAverage: result.cumulativeGradePointAverage ?? null,
          gradePointAverage:
            typeof result.gradePointAverage === "number" ? result.gradePointAverage : null,
          attendanceFrom: result.attendanceFrom ?? null,
          attendanceTo: result.attendanceTo ?? null,
          percentage: typeof result.percentage === "number" ? result.percentage : null,
          grade: text(result.grade) || null,
          status: text(result.status),
          subjects: attendanceRows(result.subjects).map((subject) => ({
            courseCode: text(subject.courseCode) || null,
            subjectName: text(subject.subjectName) || "Subject",
            credits: subject.credits ?? null,
            gradePoint: subject.gradePoint ?? null,
            classesHeld: subject.classesHeld ?? null,
            classesAttended: subject.classesAttended ?? null,
            percentage: typeof subject.percentage === "number" ? subject.percentage : null,
            grade: text(subject.grade) || null,
            status: text(subject.status),
            components: attendanceRows(subject.components).map((component) => ({
              name: text(component.componentName) || "Assessment",
              score: typeof component.score === "number" ? component.score : null,
              maximumMarks: Number(component.maximumMarks ?? 0),
              status: text(component.status),
            })),
          })),
        },
      ];
    });
    return { examinations, results };
  };

  const learningResources = resources
    .filter((resource) => {
      if (resource.status !== "ACTIVE") return false;
      if (!validDateTime(resource.updatedAt)) return false;
      if (enrollment.sectionId && resource.sectionId === enrollment.sectionId) return true;
      return offeringIds.has(text(resource.subjectOfferingId));
    })
    .sort((left, right) => text(right.updatedAt).localeCompare(text(left.updatedAt)))
    .map((resource) => ({
      title: text(resource.title) || "Learning resource",
      description: text(resource.description),
      subjectName: text(resource.subjectName) || "Subject",
      resourceType: text(resource.resourceType),
      fileId: text(resource.fileId) || null,
      fileName: text(resource.fileName) || null,
      externalUrl: text(resource.externalUrl) || null,
      updatedAt: text(resource.updatedAt),
    }));
  const notices = updates
    .filter((update) => {
      if (update.status !== "PUBLISHED" || update.audience !== "STUDENTS_AND_PARENTS") return false;
      if (!validDate(dateOnly(update.updateDate))) return false;
      if (enrollment.sectionId && update.sectionId === enrollment.sectionId) return true;
      return offeringIds.has(text(update.subjectOfferingId));
    })
    .sort((left, right) => text(right.updateDate).localeCompare(text(left.updateDate)))
    .map((update) => ({
      date: dateOnly(update.updateDate),
      title: text(update.title) || "Class update",
      message: text(update.message),
      subjectName: text(update.subjectName) || "Class update",
    }));

  const readPractice = async () => {
    const today = institutionDate(new Date());
    const tasks = offeringIds.size
      ? (
          await store.list("teacher_coursework", tenantId, {
            campusId: enrollment.campusId,
            academicYearId: enrollment.academicYearId,
            status: "PUBLISHED",
            subjectOfferingId: { $in: [...offeringIds] },
            assignedDate: { $lte: today },
          })
        )
          .filter(
            (row) =>
              row.status === "PUBLISHED" &&
              offeringIds.has(text(row.subjectOfferingId)) &&
              (!row.sectionId || row.sectionId === enrollment.sectionId) &&
              (!row.subjectBatchId || batchIds.has(text(row.subjectBatchId))) &&
              validDate(dateOnly(row.assignedDate)) &&
              dateOnly(row.assignedDate) <= today,
          )
          .map((row) => ({
            id: text(row.id),
            version: Number(row.version) || 1,
            title: text(row.title),
            instructions: text(row.instructions),
            subjectName: text(row.subjectName),
            assignedDate: dateOnly(row.assignedDate),
            submissionDate: validDate(dateOnly(row.submissionDate))
              ? dateOnly(row.submissionDate)
              : null,
          }))
          .sort((a, b) => b.assignedDate.localeCompare(a.assignedDate))
      : [];
    const answers = tasks.length
      ? await store.list("coursework_submissions", tenantId, {
          campusId: enrollment.campusId,
          academicYearId: enrollment.academicYearId,
          studentId,
          courseworkId: { $in: tasks.map((task) => task.id) },
        })
      : [];
    const byTask = new Map(
      answers
        .filter((answer) => answer.studentId === studentId)
        .map((answer) => [text(answer.courseworkId), answer]),
    );
    const practice = tasks.map((task) => {
      const answer = byTask.get(task.id);
      return {
        ...task,
        submission: answer
          ? {
              status: text(answer.status),
              version: Number(answer.version),
              submittedAt: text(answer.submittedAt),
              feedback: text(answer.feedback) || null,
              responseText: text(answer.responseText) || null,
            }
          : null,
      };
    });
    return practice;
  };

  const [timetable, { examinations, results }, practice] = await Promise.all([
    readTimetable(),
    readExams(),
    readPractice(),
  ]);
  return { timetable, examinations, results, learningResources, notices, practice };
}

function summarizeAttendance(
  attendanceSessions: PlanningDocument[],
  studentId: string,
  degree?: DegreePlacement,
) {
  const sessions = attendanceSessions
    .flatMap((session) => {
      if (session.status && session.status !== "SUBMITTED") return [];
      const corrected = attendanceRows(session.correctionHistory).some((revision) =>
        attendanceRows(revision.changes).some((change) => change.studentId === studentId),
      );
      const entry = attendanceRows(session.students).find((row) => row.studentId === studentId);
      if (!entry || (entry.status !== "PRESENT" && entry.status !== "ABSENT")) return [];
      const date = String(session.date ?? "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
      if (degree && (date < degree.startDate || date > degree.endDate)) return [];
      return [
        {
          date,
          subjectName: String(session.subjectName ?? "Subject"),
          status: entry.status,
          ...(text(session.startTime) ? { startTime: text(session.startTime) } : {}),
          ...(text(session.endTime) ? { endTime: text(session.endTime) } : {}),
          ...(corrected ? { corrected: true } : {}),
        },
      ];
    })
    .sort(
      (left, right) =>
        right.date.localeCompare(left.date) ||
        (right.startTime ?? "").localeCompare(left.startTime ?? ""),
    );

  const bySubject = new Map<string, { held: number; attended: number }>();
  for (const session of sessions) {
    const current = bySubject.get(session.subjectName) ?? { held: 0, attended: 0 };
    current.held += 1;
    if (session.status === "PRESENT") current.attended += 1;
    bySubject.set(session.subjectName, current);
  }

  const attended = sessions.filter((session) => session.status === "PRESENT").length;
  const absent = sessions.length - attended;
  return {
    held: sessions.length,
    attended,
    absent,
    percentage: sessions.length ? Math.round((attended / sessions.length) * 10000) / 100 : null,
    bySubject: [...bySubject.entries()]
      .map(([subjectName, values]) => ({
        subjectName,
        ...values,
        percentage: Math.round((values.attended / values.held) * 10000) / 100,
      }))
      .sort((left, right) => left.subjectName.localeCompare(right.subjectName)),
    recentSessions: sessions.slice(0, 50),
  };
}

// Load only the selected term. Choosing a semester never accepts a caller-supplied date range.
export async function getPortalSemesterAttendance(
  tenantId: string,
  studentId: string,
  semesterId: string,
  deps: StudentPortalContextDependencies = {},
) {
  const students = await (deps.students ?? studentRepository());
  const record = await students.getById(tenantId, studentId);
  const current = record?.enrollment;
  if (!current?.degree || current.status !== "ACTIVE" || !semesterId)
    throw new NotFoundError("Semester is unavailable.");
  const batchId = current.degree.batchId;
  const placements = (await students.degreeHistory?.(tenantId, studentId)) ?? [];
  const term = [current, ...placements].find(
    (e) =>
      e.tenantId === tenantId &&
      e.studentId === studentId &&
      e.campusId === current.campusId &&
      e.programId === current.programId &&
      e.status !== "CANCELLED" &&
      e.degree?.batchId === batchId &&
      e.degree.semesterId === semesterId,
  );
  if (!term?.degree) throw new NotFoundError("Semester is unavailable.");
  const sessions = await (deps.store ?? planningStore()).list("attendance_sessions", tenantId, {
    campusId: term.campusId,
    academicYearId: term.academicYearId,
    status: "SUBMITTED",
    "students.studentId": studentId,
    date: { $gte: term.degree.startDate, $lte: term.degree.endDate },
  });
  return summarizeAttendance(sessions, studentId, term.degree);
}

export async function getStudentPortalContext(
  tenantIdValue: string,
  studentIdValue: string,
  dependencies: StudentPortalContextDependencies = {},
) {
  const tenantId = tenantIdValue.trim();
  const studentId = studentIdValue.trim();
  if (!tenantId || !studentId) {
    throw new ValidationError([
      { field: "context", message: "tenantId and studentId are required" },
    ]);
  }

  const [[students, studentRecord], academicYears] = await Promise.all([
    Promise.resolve(dependencies.students ?? studentRepository()).then(
      async (repository) => [repository, await repository.getById(tenantId, studentId)] as const,
    ),
    dependencies.academicYears ?? dependencies.loadAcademicYears?.(tenantId),
  ]);
  if (!studentRecord) throw new NotFoundError("student was not found");

  const { student } = studentRecord;
  const { enrollment, history, active, calendar } = await portalPlacement(
    students,
    studentRecord,
    academicYears,
  );
  const store = dependencies.store ?? (await planningStore());
  const [academicClass, section, program, attendanceSessions, academicData] = await Promise.all([
    (dependencies.classes ?? classRepository).getById(tenantId, enrollment.classId),
    enrollment.sectionId
      ? (dependencies.sections ?? sectionRepository).getById(tenantId, enrollment.sectionId)
      : Promise.resolve(null),
    (dependencies.programs ?? programRepository).getById(tenantId, enrollment.programId),
    store.list("attendance_sessions", tenantId, {
      campusId: enrollment.campusId,
      academicYearId: enrollment.academicYearId,
      status: "SUBMITTED",
      "students.studentId": studentId,
    }),
    academicPortalData(tenantId, studentId, enrollment, store),
  ]);
  const studyYears = Array.from(
    new Map(
      history.map((e) => {
        if (!e.degree)
          return [
            e.academicYearId,
            {
              id: e.academicYearId,
              studyYear: 0,
              name: calendar.get(e.academicYearId)?.name ?? "",
            },
          ] as const;
        const start = Number(e.degree.startDate?.slice(0, 4));
        const end = Number(e.degree.endDate?.slice(0, 4));
        const first =
          e.degree!.calendarYear ??
          Number(e.degree.batchName?.slice(0, 4)) + e.degree!.studyYear - 1;
        const year = Number.isInteger(first) && first >= start - 1 && first <= end ? first : start;
        return [
          e.academicYearId,
          {
            id: e.academicYearId,
            studyYear: e.degree!.studyYear,
            name:
              calendar.get(e.academicYearId)?.name ??
              (Number.isFinite(year) ? year + "-" + (year + 1) : ""),
          },
        ];
      }),
    ).values(),
  );
  const dateOfBirth = student.dateOfBirth?.toISOString().slice(0, 10);

  return {
    studentId: student.id,
    registrationNumber: student.registrationNumber,
    fullName: student.name,
    ...(student.dateOfBirth ? { dateOfBirth } : {}),
    ...(student.gender ? { gender: student.gender } : {}),
    ...(student.phone ? { phone: student.phone } : {}),
    ...(student.email ? { email: student.email } : {}),
    ...(student.address ? { address: student.address } : {}),
    ...(student.guardian.name ? { guardianName: student.guardian.name } : {}),
    ...(student.guardian.phone ? { guardianPhone: student.guardian.phone } : {}),
    ...(student.guardian.relation ? { guardianRelation: student.guardian.relation } : {}),
    campusId: enrollment.campusId,
    academicYearId: enrollment.academicYearId,
    degree: enrollment.degree ?? null,
    ...(enrollment.degree || academicYears
      ? { currentAcademicYearId: active?.academicYearId ?? null, studyYears }
      : {}),
    className: academicClass?.name ?? null,
    sectionName: section?.name ?? null,
    programName: program?.name ?? null,
    academicUnitId: program?.academicUnitId ?? null,
    ...(enrollment.rollNumber ? { rollNumber: enrollment.rollNumber } : {}),
    attendance: summarizeAttendance(attendanceSessions, studentId, enrollment.degree),
    ...(enrollment.degree
      ? {
          studySemesters: [
            ...new Map(
              [...history, enrollment].map((e) => [e.degree!.semesterId, e.degree!]),
            ).values(),
          ].sort((a, b) => b.semesterNumber - a.semesterNumber),
        }
      : {}),
    ...academicData,
  };
}

export async function submitPracticeResponse(
  data: Record<string, unknown>,
  deps: StudentPortalContextDependencies = {},
) {
  const tenantId = text(data.tenantId),
    studentId = text(data.studentId),
    userId = text(data.actorId),
    courseworkId = text(data.courseworkId),
    responseText = text(data.responseText);
  if (
    !tenantId ||
    !studentId ||
    !userId ||
    !courseworkId ||
    !responseText ||
    responseText.length > 5000
  )
    throw new ValidationError([
      { field: "responseText", message: "Enter a response of up to 5,000 characters." },
    ]);
  const repository = deps.engagement ?? teacherEngagementRepository();
  const [record, task] = await Promise.all([
    (await (deps.students ?? studentRepository())).getById(tenantId, studentId),
    repository.getCoursework(tenantId, courseworkId),
  ]);
  const today = institutionDate(new Date());
  if (
    !record ||
    record.student.status !== "ACTIVE" ||
    record.enrollment.status !== "ACTIVE" ||
    !task ||
    task.status !== "PUBLISHED" ||
    task.campusId !== record.enrollment.campusId ||
    task.academicYearId !== record.enrollment.academicYearId ||
    task.assignedDate > today ||
    task.version !== data.courseworkVersion
  )
    throw new NotFoundError("This assignment is no longer available. Refresh your coursework.");
  const { student, enrollment } = record;
  const store = deps.store ?? (await planningStore());
  const [offerings, batches, choices, prior] = await Promise.all([
    store.list("subject_offerings", tenantId, {
      id: task.subjectOfferingId,
      campusId: enrollment.campusId,
      academicYearId: enrollment.academicYearId,
      status: "ACTIVE",
    }),
    store.list("subject_batch_memberships", tenantId, { studentId }),
    store.list("student_subject_choices", tenantId, { studentId }),
    store.list("coursework_submissions", tenantId, { studentId, courseworkId }),
  ]);
  const { batchIds, offeringIds } = practiceScope(enrollment, offerings, batches, choices);
  if (
    !offeringIds.has(task.subjectOfferingId) ||
    (task.sectionId && task.sectionId !== enrollment.sectionId) ||
    (task.subjectBatchId && !batchIds.has(task.subjectBatchId))
  )
    throw new NotFoundError("Assignment not found.");
  // A deterministic, bounded key keeps retries on one document, including concurrent first submissions.
  const bytes = new TextEncoder().encode(JSON.stringify([tenantId, studentId, courseworkId]));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const id =
    "submission_" +
    Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("");
  const current = await repository.getSubmission(
    tenantId,
    text(
      prior.find((row) => row.studentId === studentId && row.courseworkId === courseworkId)?.id,
    ) || id,
  );
  if (
    current &&
    (current.studentId !== studentId ||
      current.teacherEmployeeId !== task.employeeId ||
      current.courseworkId !== courseworkId)
  )
    throw new NotFoundError("Assignment not found.");
  const receipt = (row: CourseworkSubmissionRecord) => ({
    status: row.status,
    version: row.version,
    submittedAt: row.submittedAt,
    responseText: row.responseText,
  });
  if (current?.status === "SUBMITTED" && current.responseText === responseText)
    return receipt(current);
  if (
    (current && current.status !== "RETURNED") ||
    (current?.version ?? 0) !== data.expectedVersion
  )
    throw new ConflictError("Your submission has changed. Refresh before trying again.");
  if (task.submissionDate && task.submissionDate < today)
    throw new ConflictError("The submission deadline has passed.");
  const now = new Date().toISOString();
  const answer: CourseworkSubmissionRecord = {
    id: current?.id ?? id,
    tenantId,
    courseworkId,
    courseworkTitle: task.title,
    studentId,
    studentName: student.name,
    teacherEmployeeId: task.employeeId,
    subjectOfferingId: task.subjectOfferingId,
    subjectName: task.subjectName,
    campusId: task.campusId,
    academicYearId: task.academicYearId,
    ...(task.className ? { className: task.className } : {}),
    ...(task.sectionId ? { sectionId: task.sectionId } : {}),
    ...(task.sectionName ? { sectionName: task.sectionName } : {}),
    ...(task.subjectBatchId ? { subjectBatchId: task.subjectBatchId } : {}),
    ...(enrollment.rollNumber ? { rollNumber: enrollment.rollNumber } : {}),
    responseText,
    submittedAt: now,
    fileIds: [],
    status: "SUBMITTED",
    createdAt: current?.createdAt ?? now,
    updatedAt: now,
    createdBy: userId,
    updatedBy: userId,
    version: (current?.version ?? 0) + 1,
    ...(current
      ? {
          previousAttempts: [
            ...(current.previousAttempts ?? []),
            {
              responseText: current.responseText ?? "",
              submittedAt: current.submittedAt,
              ...(current.feedback ? { feedback: current.feedback } : {}),
              ...(current.reviewedAt ? { reviewedAt: current.reviewedAt } : {}),
              ...(current.reviewedBy ? { reviewedBy: current.reviewedBy } : {}),
            },
          ],
        }
      : {}),
  };
  return receipt(await repository.saveSubmission(answer, current?.version));
}
