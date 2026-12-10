import type {
  TeacherWorkloadWorkspace,
  WorkloadAssignmentView,
  WorkloadLessonView,
} from "../teacher-workload/teacher-workload.model";

export interface TeacherClassWorkspaceInput {
  academicYearId?: string;
  subjectOfferingId: string;
}

export interface TeacherClassStudentView {
  studentId: string;
  studentName: string;
  admissionNumber: string;
  registrationNumber: string;
  rollNumber?: string;
  status: string;
}

export interface TeacherClassAttendanceSummary {
  sessionCount: number;
  presentCount: number;
  absentCount: number;
  recordedCount: number;
  attendanceRate: number | null;
}

export interface TeacherClassWorkspace {
  teacher: TeacherWorkloadWorkspace["teacher"];
  academicYear: TeacherWorkloadWorkspace["academicYear"];
  assignment: WorkloadAssignmentView;
  students: TeacherClassStudentView[];
  timetableEntries: WorkloadLessonView[];
  attendanceSummary: TeacherClassAttendanceSummary;
}
