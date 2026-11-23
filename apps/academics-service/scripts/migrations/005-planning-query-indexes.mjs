import { getMongoConnection } from "@school-erp/mongodb";

const connection = await getMongoConnection(process.env);
const db = connection.client.db(connection.dbName);

const commonCollections = [
  "curriculum_subjects",
  "subject_components",
  "academic_year_subject_plans",
  "academics_classes",
  "academics_sections",
  "section_subject_exceptions",
  "subject_choice_groups",
  "student_subject_choices",
  "teaching_groups",
  "teaching_group_memberships",
  "subject_batches",
  "subject_batch_memberships",
  "subject_offerings",
  "parallel_timetable_blocks",
  "employee_campus_assignments",
  "teacher_subject_eligibility",
  "teaching_assignments_v2",
  "academic_responsibilities",
  "teacher_availability",
  "teacher_workload_policies",
  "rooms",
  "campus_travel_rules",
  "timetable_period_sets",
  "timetable_period_slots",
  "timetable_versions",
  "timetable_entries",
  "timetable_constraints",
  "timetable_validation_runs",
  "timetable_conflicts",
  "timetable_day_patterns",
  "timetable_temporary_overrides",
  "timetable_generation_runs",
  "attendance_sessions",
  "assessment_definitions",
  "examination_events",
  "examination_schemes",
  "examination_rosters",
  "examination_candidates",
  "examination_logistics",
  "examination_seats",
  "examination_attendance",
  "examination_marks",
  "examination_results",
  "examination_result_runs",
  "examination_approvals",
  "examination_correction_cases",
  "marks_sheets",
];

const workloadIndexes = [
  ["timetable_versions", { tenantId: 1, academicYearId: 1, status: 1, updatedAt: -1 }],
  ["teaching_assignments_v2", { tenantId: 1, employeeId: 1, status: 1, academicYearId: 1 }],
  ["subject_offerings", { tenantId: 1, academicYearId: 1, status: 1 }],
  ["teacher_availability", { tenantId: 1, employeeId: 1, academicYearId: 1, status: 1 }],
  ["employee_campus_assignments", { tenantId: 1, employeeId: 1, status: 1 }],
  ["academic_responsibilities", { tenantId: 1, employeeId: 1, academicYearId: 1, status: 1 }],
  ["subject_batches", { tenantId: 1, academicYearId: 1, status: 1 }],
  ["timetable_entries", { tenantId: 1, status: 1, timetableVersionId: 1 }],
  ["timetable_period_slots", { tenantId: 1, status: 1, periodSetId: 1, sequence: 1 }],
  ["attendance_sessions", { tenantId: 1, academicYearId: 1, date: 1, sectionId: 1, status: 1 }],
  ["marks_sheets", { tenantId: 1, academicYearId: 1, assessmentId: 1, subjectOfferingId: 1 }],
  ["assessment_definitions", { tenantId: 1, academicYearId: 1, assessmentDate: -1 }],
  ["examination_events", { tenantId: 1, campusId: 1, academicYearId: 1, startDate: 1 }],
  ["examination_events", { tenantId: 1, campusId: 1, status: 1, updatedAt: -1 }],
  ["examination_logistics", { tenantId: 1, campusId: 1, eventId: 1, paperId: 1 }],
  ["examination_logistics", { tenantId: 1, evaluatorEmployeeIds: 1, updatedAt: -1 }],
  ["examination_schemes", { tenantId: 1, campusId: 1, academicYearId: 1, status: 1 }],
  ["examination_schemes", { tenantId: 1, programId: 1, status: 1 }],
  [
    "examination_candidates",
    { tenantId: 1, eventId: 1, status: 1, classId: 1, rollNumber: 1, admissionNumber: 1 },
  ],
  [
    "examination_seats",
    { tenantId: 1, eventId: 1, paperId: 1, generation: 1, classId: 1, seatLabel: 1 },
  ],
  ["examination_attendance", { tenantId: 1, eventId: 1, paperId: 1, status: 1 }],
  ["examination_marks", { tenantId: 1, eventId: 1, paperId: 1, status: 1 }],
  ["examination_approvals", { tenantId: 1, eventId: 1, resultVersion: 1, status: 1 }],
  ["examination_result_runs", { tenantId: 1, campusId: 1, status: 1, updatedAt: -1 }],
  ["examination_correction_cases", { tenantId: 1, eventId: 1, status: 1, requestedAt: -1 }],
  ["examination_correction_cases", { tenantId: 1, markId: 1, status: 1 }],
];

const uniqueIndexes = [
  ["examination_schemes", { tenantId: 1, campusId: 1, academicYearId: 1, nameKey: 1 }],
  ["examination_rosters", { tenantId: 1, eventId: 1 }],
  ["examination_candidates", { tenantId: 1, eventId: 1, enrollmentId: 1 }],
  ["examination_logistics", { tenantId: 1, eventId: 1, paperId: 1 }],
  ["examination_logistics", { tenantId: 1, campusId: 1, reservationSlots: 1 }],
  ["examination_seats", { tenantId: 1, eventId: 1, paperId: 1, generation: 1, candidateId: 1 }],
  ["examination_attendance", { tenantId: 1, eventId: 1, paperId: 1, candidateId: 1 }],
  ["examination_marks", { tenantId: 1, eventId: 1, paperId: 1, candidateId: 1 }],
  ["examination_results", { tenantId: 1, eventId: 1, resultVersion: 1, candidateId: 1 }],
  ["examination_result_runs", { tenantId: 1, eventId: 1, resultVersion: 1 }],
  ["examination_approvals", { tenantId: 1, eventId: 1, resultVersion: 1, sequence: 1 }],
];

try {
  for (const name of commonCollections) {
    const collection = db.collection(name);
    await collection.createIndex({ tenantId: 1, status: 1 });
    await collection.createIndex({ tenantId: 1, updatedAt: -1 });
  }
  for (const [name, keys] of workloadIndexes) {
    await db.collection(name).createIndex(keys);
  }
  for (const [name, keys] of uniqueIndexes) {
    await db.collection(name).createIndex(keys, { unique: true });
  }
  console.log(
    JSON.stringify({
      commonCollections: commonCollections.length,
      workloadIndexes: workloadIndexes.length,
      uniqueIndexes: uniqueIndexes.length,
    }),
  );
} finally {
  await connection.client.close();
}
