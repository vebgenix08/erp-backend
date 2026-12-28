import { BadRequestError, ConflictError, NotFoundError } from "@school-erp/errors";
import {
  createTenantMongoCollection,
  getMongoConnection,
  type MongoEnvLike,
  type TenantFilter,
  type TenantMongoCollection,
  withTransaction,
} from "@school-erp/mongodb";
import type { ClientSession } from "mongodb";
import type {
  CreateStudentFromAdmissionInput,
  EnrollmentRecord,
  StudentListFilter,
  StudentPage,
  StudentRecord,
  StudentWithEnrollment,
  UpdateStudentProfile,
} from "./students.model";
interface StudentDocument extends StudentRecord {
  _id: string;
}
interface EnrollmentDocument extends EnrollmentRecord {
  _id: string;
}
interface SequenceDocument {
  _id: string;
  tenantId: string;
  value: number;
}
export interface CreateStudentPersistenceInput extends CreateStudentFromAdmissionInput {
  studentId?: string;
  enrollmentId?: string;
  degree?: EnrollmentRecord["degree"];
  expectedEnrollmentId?: string;
  registrationNumber?: string;
  rollNumber?: string;
}
type ExitInput = {
  tenantId: string;
  studentId: string;
  enrollmentId: string;
  changedBy: string;
  reason: string;
  action: "BREAK" | "COMPLETE" | "WITHDRAW";
};
export interface StudentRepository {
  endPlacement?(input: ExitInput): Promise<StudentWithEnrollment>;
  enrollmentHistory?(tenantId: string, studentId: string): Promise<EnrollmentRecord[]>;
  degreeHistory?(tenantId: string, studentId: string): Promise<EnrollmentRecord[]>;
  createFromAdmission(
    tenantId: string,
    input: CreateStudentPersistenceInput,
    programId: string,
  ): Promise<StudentWithEnrollment>;
  getById(tenantId: string, id: string): Promise<StudentWithEnrollment | null>;
  getByAdmissionApplicationId(
    tenantId: string,
    applicationId: string,
  ): Promise<StudentWithEnrollment | null>;
  list(tenantId: string, filter?: StudentListFilter): Promise<StudentWithEnrollment[]>;
  listPage(tenantId: string, filter: StudentListFilter): Promise<StudentPage>;
  updateProfile(
    tenantId: string,
    studentId: string,
    input: UpdateStudentProfile,
  ): Promise<StudentWithEnrollment>;
  changeEnrollment(
    tenantId: string,
    studentId: string,
    input: {
      enrollmentId?: string;
      degree?: EnrollmentRecord["degree"];
      expectedEnrollmentId?: string;
      promotion?: EnrollmentRecord["promotion"];
      resume?: boolean;
      campusId: string;
      academicYearId: string;
      programId: string;
      classId: string;
      sectionId?: string;
      rollNumber?: string;
      registrationNumber?: string;
      changedBy: string;
    },
  ): Promise<{ current: StudentWithEnrollment; previousEnrollmentId: string }>;
  registrationNumberExists(
    tenantId: string,
    registrationNumber: string,
    excludeStudentId?: string,
  ): Promise<boolean>;
  rollNumberExists(
    tenantId: string,
    academicYearId: string,
    sectionId: string,
    rollNumber: string,
    excludeEnrollmentId?: string,
  ): Promise<boolean>;
  setRegistrationNumber(
    tenantId: string,
    studentId: string,
    registrationNumber: string,
  ): Promise<void>;
  setRegistrationNumbers(
    tenantId: string,
    values: Array<{ studentId: string; registrationNumber: string }>,
  ): Promise<void>;
  setEnrollmentRollNumber(
    tenantId: string,
    enrollmentId: string,
    rollNumber: string,
  ): Promise<void>;
  setEnrollmentRollNumbers(
    tenantId: string,
    values: Array<{ enrollmentId: string; rollNumber: string }>,
  ): Promise<void>;
  setClassRepresentative(
    tenantId: string,
    input: {
      campusId: string;
      academicYearId: string;
      classId: string;
      sectionId: string;
      studentId: string;
    },
  ): Promise<StudentWithEnrollment>;
}
const tenant = (value: string) => {
  const normalized = value.trim();
  if (!normalized) throw new BadRequestError("tenantId is required");
  return normalized;
};
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const cloneStudent = (item: StudentRecord): StudentRecord => {
  const cloned: StudentRecord = {
    ...item,
    guardian: { ...item.guardian },
    createdAt: new Date(item.createdAt),
    updatedAt: new Date(item.updatedAt),
  };
  if (item.dateOfBirth) cloned.dateOfBirth = new Date(item.dateOfBirth);
  else delete cloned.dateOfBirth;
  return cloned;
};
const cloneEnrollment = (item: EnrollmentRecord): EnrollmentRecord => ({
  ...item,
  enrolledAt: new Date(item.enrolledAt),
  createdAt: new Date(item.createdAt),
  updatedAt: new Date(item.updatedAt),
});
const pair = (student: StudentRecord, enrollment: EnrollmentRecord): StudentWithEnrollment => ({
  student: cloneStudent(student),
  enrollment: cloneEnrollment(enrollment),
});
// Build choices from the whole scoped enrolment set, not just the visible page.
function degreeOptions(enrollments: EnrollmentRecord[], filter: StudentListFilter) {
  const unique = new Map<
    string,
    {
      batchId: string;
      batchName: string;
      classId: string;
      semesterNumber: number;
      studyYear: number;
    }
  >();
  for (const row of enrollments) {
    if (
      !row.degree ||
      (filter.classId && filter.classId !== row.classId) ||
      (filter.sectionId && filter.sectionId !== row.sectionId)
    )
      continue;
    const { batchId, batchName, semesterNumber, studyYear, semesterId } = row.degree;
    unique.set(semesterId, { batchId, batchName, semesterNumber, studyYear, classId: row.classId });
  }
  return Array.from(unique.values()).sort(
    (l, r) => r.batchName.localeCompare(l.batchName) || l.semesterNumber - r.semesterNumber,
  );
}

export class InMemoryStudentRepository implements StudentRepository {
  private readonly students = new Map<string, StudentRecord>();
  private readonly enrollments = new Map<string, EnrollmentRecord>();
  private readonly sequences = new Map<string, number>();
  private next(tenantId: string, yearId: string) {
    const key = `${tenantId}:${yearId}`;
    const value = (this.sequences.get(key) ?? 0) + 1;
    this.sequences.set(key, value);
    return `REG-${yearId
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(-8)
      .toUpperCase()}-${String(value).padStart(5, "0")}`;
  }
  async createFromAdmission(
    tenantId: string,
    input: CreateStudentPersistenceInput,
    programId: string,
  ) {
    const tid = tenant(tenantId),
      existing = await this.getByAdmissionApplicationId(tid, input.admissionApplicationId);
    if (existing) return existing;
    const stagedStudent = [...this.students.values()].find(
      (item) =>
        item.tenantId === tid && item.admissionApplicationId === input.admissionApplicationId,
    );
    if (stagedStudent) {
      if (stagedStudent.admissionNumber !== input.admissionNumber)
        throw new ConflictError("admission number does not match the staged student record");
      const currentEnrollment = [...this.enrollments.values()].find(
        (item) =>
          item.tenantId === tid && item.studentId === stagedStudent.id && item.status === "ACTIVE",
      );
      if (currentEnrollment) return pair(stagedStudent, currentEnrollment);
      const now = new Date();
      const enrollment: EnrollmentRecord = {
        id: input.enrollmentId ?? `enrollment_${crypto.randomUUID()}`,
        tenantId: tid,
        studentId: stagedStudent.id,
        campusId: input.campusId,
        academicYearId: input.academicYearId,
        programId,
        classId: input.classId,
        ...(input.degree ? { degree: input.degree } : {}),
        status: "ACTIVE",
        enrolledAt: new Date(input.confirmedAt),
        createdBy: input.confirmedBy,
        createdAt: now,
        updatedAt: now,
      };
      if (input.sectionId) enrollment.sectionId = input.sectionId;
      if (input.rollNumber) enrollment.rollNumber = input.rollNumber;
      this.enrollments.set(enrollment.id, cloneEnrollment(enrollment));
      const placedStudent = {
        ...stagedStudent,
        status: "ACTIVE" as const,
        placementStatus: "PLACED",
        updatedAt: now,
      };
      this.students.set(stagedStudent.id, cloneStudent(placedStudent));
      return pair(placedStudent, enrollment);
    }
    if (
      [...this.students.values()].some(
        (item) => item.tenantId === tid && item.admissionNumber === input.admissionNumber,
      )
    )
      throw new ConflictError("admission number already belongs to a student");
    const at = new Date(input.confirmedAt),
      now = new Date();
    const student: StudentRecord = {
      id: input.studentId ?? `student_${crypto.randomUUID()}`,
      tenantId: tid,
      admissionApplicationId: input.admissionApplicationId,
      admissionNumber: input.admissionNumber,
      registrationNumber: input.registrationNumber ?? this.next(tid, input.academicYearId),
      name: input.studentName,
      phone: input.phone,
      guardian: { ...(input.parentName ? { name: input.parentName } : {}) },
      status: "ACTIVE",
      createdBy: input.confirmedBy,
      createdAt: now,
      updatedAt: now,
    };
    if (input.dateOfBirth) student.dateOfBirth = new Date(input.dateOfBirth);
    if (input.gender) student.gender = input.gender;
    if (input.email) student.email = input.email;
    if (input.address) student.address = input.address;
    if (input.parentPhone) student.guardian.phone = input.parentPhone;
    if (input.parentRelation) student.guardian.relation = input.parentRelation;
    const enrollment: EnrollmentRecord = {
      id: input.enrollmentId ?? `enrollment_${crypto.randomUUID()}`,
      tenantId: tid,
      studentId: student.id,
      campusId: input.campusId,
      academicYearId: input.academicYearId,
      programId,
      classId: input.classId,
      ...(input.degree ? { degree: input.degree } : {}),
      status: "ACTIVE",
      enrolledAt: at,
      createdBy: input.confirmedBy,
      createdAt: now,
      updatedAt: now,
    };
    if (input.sectionId) enrollment.sectionId = input.sectionId;
    if (input.rollNumber) enrollment.rollNumber = input.rollNumber;
    this.students.set(student.id, cloneStudent(student));
    this.enrollments.set(enrollment.id, cloneEnrollment(enrollment));
    return pair(student, enrollment);
  }
  async enrollmentHistory(tenantId: string, studentId: string) {
    return [...this.enrollments.values()]
      .filter((row) => row.tenantId === tenantId && row.studentId === studentId)
      .map(cloneEnrollment);
  }
  async degreeHistory(tenantId: string, studentId: string) {
    return [...this.enrollments.values()]
      .filter((row) => row.tenantId === tenantId && row.studentId === studentId && row.degree)
      .map(cloneEnrollment);
  }
  async getById(tenantId: string, id: string) {
    const student = this.students.get(id);
    if (!student || student.tenantId !== tenant(tenantId)) return null;
    const enrollment = [...this.enrollments.values()].find(
      (item) =>
        item.tenantId === student.tenantId &&
        item.studentId === id &&
        ["ACTIVE", "ON_BREAK", "FINISHED", "WITHDRAWN"].includes(item.status),
    );
    return enrollment ? pair(student, enrollment) : null;
  }
  async getByAdmissionApplicationId(tenantId: string, applicationId: string) {
    const tid = tenant(tenantId),
      student = [...this.students.values()].find(
        (item) => item.tenantId === tid && item.admissionApplicationId === applicationId,
      );
    return student ? this.getById(tid, student.id) : null;
  }
  async list(tenantId: string, filter: StudentListFilter = {}) {
    const page = await this.listPage(tenantId, {
      ...filter,
      page: Math.floor((filter.offset ?? 0) / (filter.limit ?? 100)) + 1,
      pageSize: filter.limit ?? 100,
    });
    return page.items;
  }
  async listPage(tenantId: string, filter: StudentListFilter = {}) {
    const tid = tenant(tenantId),
      rows: StudentWithEnrollment[] = [],
      scopedRows: StudentWithEnrollment[] = [];
    for (const student of this.students.values()) {
      if (student.tenantId !== tid) continue;
      const enrollment = [...this.enrollments.values()].find(
        (item) =>
          item.tenantId === tid &&
          item.studentId === student.id &&
          ["ACTIVE", "ON_BREAK", "FINISHED", "WITHDRAWN"].includes(item.status),
      );
      if (!enrollment) continue;
      if (
        (filter.campusId && enrollment.campusId !== filter.campusId) ||
        (filter.academicYearId && enrollment.academicYearId !== filter.academicYearId)
      )
        continue;
      scopedRows.push(pair(student, enrollment));
      if (
        (filter.batchId && enrollment.degree?.batchId !== filter.batchId) ||
        (filter.semesterNumber && enrollment.degree?.semesterNumber !== filter.semesterNumber) ||
        (filter.status && student.status !== filter.status) ||
        (filter.classId && enrollment.classId !== filter.classId) ||
        (filter.sectionId && enrollment.sectionId !== filter.sectionId)
      )
        continue;
      if (
        filter.search &&
        !(
          filter.searchNameOnly
            ? student.name
            : `${student.name} ${student.registrationNumber} ${student.admissionNumber} ${student.phone} ${enrollment.rollNumber ?? ""}`
        )
          .toLowerCase()
          .includes(filter.search.toLowerCase())
      )
        continue;
      rows.push(pair(student, enrollment));
    }
    const page = filter.page ?? 1;
    const pageSize = filter.pageSize ?? 25;
    const sortBy = filter.sortBy ?? "name";
    const sortDirection = filter.sortDirection ?? "ASC";
    const direction = sortDirection === "ASC" ? 1 : -1;
    rows.sort((left, right) => {
      const leftValue =
        sortBy === "createdAt"
          ? left.student.createdAt.getTime()
          : left.student[sortBy].toLowerCase();
      const rightValue =
        sortBy === "createdAt"
          ? right.student.createdAt.getTime()
          : right.student[sortBy].toLowerCase();
      const compared =
        typeof leftValue === "number"
          ? leftValue - (rightValue as number)
          : leftValue.localeCompare(rightValue as string);
      return compared === 0
        ? left.student.id.localeCompare(right.student.id)
        : compared * direction;
    });
    const total = rows.length;
    const offset = (page - 1) * pageSize;
    const overall = {
      total: scopedRows.length,
      active: scopedRows.filter((item) => item.student.status === "ACTIVE").length,
      inactive: scopedRows.filter((item) => item.student.status === "INACTIVE").length,
      missingSection: scopedRows.filter(
        (item) => item.student.status === "ACTIVE" && !item.enrollment.sectionId,
      ).length,
    };
    return {
      items: rows.slice(offset, offset + pageSize),
      degreeOptions: degreeOptions(
        scopedRows.map((row) => row.enrollment),
        filter,
      ),
      overall,
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
      sortBy,
      sortDirection,
    };
  }
  async endPlacement(input: ExitInput) {
    const { tenantId, studentId, enrollmentId, action } = input;
    const enrollment = this.enrollments.get(enrollmentId),
      student = this.students.get(studentId);
    if (
      !student ||
      student.tenantId !== tenantId ||
      student.status !== "ACTIVE" ||
      !enrollment ||
      (action !== "WITHDRAW" && !enrollment.degree) ||
      enrollment.tenantId !== tenantId ||
      enrollment.studentId !== studentId ||
      enrollment.status !== "ACTIVE"
    )
      throw new ConflictError("Placement changed. Refresh before continuing.");
    enrollment.status =
      action === "WITHDRAW" ? "WITHDRAWN" : action === "BREAK" ? "ON_BREAK" : "FINISHED";
    enrollment.exit = { reason: input.reason, by: input.changedBy, at: new Date().toISOString() };
    enrollment.isClassRepresentative = false;
    student.status = action === "COMPLETE" ? "GRADUATED" : "INACTIVE";
    return pair(student, enrollment);
  }
  async changeEnrollment(
    tenantId: string,
    studentId: string,
    input: {
      enrollmentId?: string;
      degree?: EnrollmentRecord["degree"];
      expectedEnrollmentId?: string;
      promotion?: EnrollmentRecord["promotion"];
      resume?: boolean;
      campusId: string;
      academicYearId: string;
      programId: string;
      classId: string;
      sectionId?: string;
      rollNumber?: string;
      registrationNumber?: string;
      changedBy: string;
    },
  ) {
    const tid = tenant(tenantId),
      existing = await this.getById(tid, studentId);
    if (!existing) throw new NotFoundError("student was not found");
    if (
      input.registrationNumber &&
      (await this.registrationNumberExists(tid, input.registrationNumber, studentId))
    )
      throw new ConflictError("registration number already belongs to a student");
    if (
      input.rollNumber &&
      input.sectionId &&
      (await this.rollNumberExists(
        tid,
        input.academicYearId,
        input.sectionId,
        input.rollNumber,
        input.enrollmentId,
      ))
    )
      throw new ConflictError("roll number already belongs to this section");
    const previous = this.enrollments.get(existing.enrollment.id)!;
    if (input.expectedEnrollmentId && input.expectedEnrollmentId !== previous.id)
      throw new ConflictError("Placement changed. Refresh before continuing.");
    if (previous.status !== (input.resume ? "ON_BREAK" : "ACTIVE"))
      throw new ConflictError("Placement changed. Refresh before continuing.");
    if (input.resume) {
      this.students.get(studentId)!.status = "ACTIVE";
      existing.student.status = "ACTIVE";
    }
    previous.status = input.resume ? "INTERRUPTED" : "COMPLETED";
    previous.updatedAt = new Date();
    this.enrollments.set(previous.id, cloneEnrollment(previous));
    const now = new Date(),
      enrollment: EnrollmentRecord = {
        id: input.enrollmentId ?? `enrollment_${crypto.randomUUID()}`,
        tenantId: tid,
        studentId,
        campusId: input.campusId,
        academicYearId: input.academicYearId,
        programId: input.programId,
        classId: input.classId,
        ...(input.degree ? { degree: input.degree } : {}),
        ...(input.promotion ? { promotion: input.promotion } : {}),
        status: "ACTIVE",
        enrolledAt: now,
        createdBy: input.changedBy,
        createdAt: now,
        updatedAt: now,
      };
    if (input.sectionId) enrollment.sectionId = input.sectionId;
    if (input.rollNumber) enrollment.rollNumber = input.rollNumber;
    this.enrollments.set(enrollment.id, cloneEnrollment(enrollment));
    const updatedStudent = input.registrationNumber
      ? {
          ...existing.student,
          registrationNumber: input.registrationNumber,
          updatedAt: now,
        }
      : existing.student;
    if (input.registrationNumber) this.students.set(studentId, cloneStudent(updatedStudent));
    return {
      current: pair(updatedStudent, enrollment),
      previousEnrollmentId: previous.id,
    };
  }
  async updateProfile(tenantId: string, studentId: string, input: UpdateStudentProfile) {
    const tid = tenant(tenantId);
    const existing = await this.getById(tid, studentId);
    if (!existing) throw new NotFoundError("student was not found");
    const updated: StudentRecord = {
      ...existing.student,
      name: input.name,
      phone: input.phone,
      guardian: { ...(input.guardian.name ? { name: input.guardian.name } : {}) },
      updatedAt: new Date(),
    };
    if (input.dateOfBirth) updated.dateOfBirth = new Date(input.dateOfBirth);
    else delete updated.dateOfBirth;
    if (input.gender) updated.gender = input.gender;
    else delete updated.gender;
    if (input.email) updated.email = input.email;
    else delete updated.email;
    if (input.address) updated.address = input.address;
    else delete updated.address;
    if (input.guardian.phone) updated.guardian.phone = input.guardian.phone;
    if (input.guardian.relation) updated.guardian.relation = input.guardian.relation;
    this.students.set(studentId, cloneStudent(updated));
    return pair(updated, existing.enrollment);
  }
  async registrationNumberExists(
    tenantId: string,
    registrationNumber: string,
    excludeStudentId?: string,
  ) {
    const tid = tenant(tenantId);
    return [...this.students.values()].some(
      (item) =>
        item.tenantId === tid &&
        item.id !== excludeStudentId &&
        item.registrationNumber === registrationNumber,
    );
  }
  async rollNumberExists(
    tenantId: string,
    academicYearId: string,
    sectionId: string,
    rollNumber: string,
    excludeEnrollmentId?: string,
  ) {
    const tid = tenant(tenantId);
    return [...this.enrollments.values()].some(
      (item) =>
        item.tenantId === tid &&
        item.id !== excludeEnrollmentId &&
        item.status === "ACTIVE" &&
        item.academicYearId === academicYearId &&
        item.sectionId === sectionId &&
        item.rollNumber === rollNumber,
    );
  }
  async setRegistrationNumber(tenantId: string, studentId: string, registrationNumber: string) {
    const tid = tenant(tenantId);
    const student = this.students.get(studentId);
    if (!student || student.tenantId !== tid) throw new NotFoundError("student was not found");
    if (
      [...this.students.values()].some(
        (item) =>
          item.tenantId === tid &&
          item.id !== studentId &&
          item.registrationNumber === registrationNumber,
      )
    )
      throw new ConflictError("registration number already belongs to a student");
    student.registrationNumber = registrationNumber;
    student.updatedAt = new Date();
    this.students.set(student.id, cloneStudent(student));
  }
  async setRegistrationNumbers(
    tenantId: string,
    values: Array<{ studentId: string; registrationNumber: string }>,
  ) {
    for (const value of values)
      await this.setRegistrationNumber(tenantId, value.studentId, value.registrationNumber);
  }
  async setEnrollmentRollNumber(tenantId: string, enrollmentId: string, rollNumber: string) {
    const tid = tenant(tenantId);
    const enrollment = this.enrollments.get(enrollmentId);
    if (!enrollment || enrollment.tenantId !== tid || enrollment.status !== "ACTIVE")
      throw new NotFoundError("active enrollment was not found");
    if (
      [...this.enrollments.values()].some(
        (item) =>
          item.tenantId === tid &&
          item.id !== enrollmentId &&
          item.status === "ACTIVE" &&
          item.academicYearId === enrollment.academicYearId &&
          item.sectionId === enrollment.sectionId &&
          item.rollNumber === rollNumber,
      )
    )
      throw new ConflictError("roll number already belongs to this section");
    enrollment.rollNumber = rollNumber;
    enrollment.updatedAt = new Date();
    this.enrollments.set(enrollment.id, cloneEnrollment(enrollment));
  }
  async setEnrollmentRollNumbers(
    tenantId: string,
    values: Array<{ enrollmentId: string; rollNumber: string }>,
  ) {
    for (const value of values)
      await this.setEnrollmentRollNumber(tenantId, value.enrollmentId, value.rollNumber);
  }
  async setClassRepresentative(
    tenantId: string,
    input: {
      campusId: string;
      academicYearId: string;
      classId: string;
      sectionId: string;
      studentId: string;
    },
  ) {
    const tid = tenant(tenantId);
    const targetStudent = this.students.get(input.studentId);
    const targetEnrollment = [...this.enrollments.values()].find(
      (enrollment) =>
        enrollment.tenantId === tid &&
        enrollment.studentId === input.studentId &&
        enrollment.status === "ACTIVE" &&
        enrollment.campusId === input.campusId &&
        enrollment.academicYearId === input.academicYearId &&
        enrollment.classId === input.classId &&
        enrollment.sectionId === input.sectionId,
    );
    if (
      !targetStudent ||
      targetStudent.tenantId !== tid ||
      targetStudent.status !== "ACTIVE" ||
      !targetEnrollment
    )
      throw new BadRequestError("class representative must be an active student in this section");
    const alreadyAssignedElsewhere = [...this.enrollments.values()].some(
      (enrollment) =>
        enrollment.tenantId === tid &&
        enrollment.studentId === input.studentId &&
        enrollment.academicYearId === input.academicYearId &&
        enrollment.status === "ACTIVE" &&
        enrollment.isClassRepresentative &&
        enrollment.sectionId !== input.sectionId,
    );
    if (alreadyAssignedElsewhere)
      throw new ConflictError(
        "This student is already the class representative for another class or section in this academic year.",
      );
    for (const enrollment of this.enrollments.values()) {
      if (
        enrollment.tenantId === tid &&
        enrollment.academicYearId === input.academicYearId &&
        enrollment.sectionId === input.sectionId
      ) {
        enrollment.isClassRepresentative = enrollment.id === targetEnrollment.id;
        enrollment.updatedAt = new Date();
        this.enrollments.set(enrollment.id, cloneEnrollment(enrollment));
      }
    }
    return pair(this.students.get(input.studentId)!, this.enrollments.get(targetEnrollment.id)!);
  }
}
class MongoStudentRepository implements StudentRepository {
  constructor(
    private readonly students: TenantMongoCollection<StudentDocument>,
    private readonly enrollments: TenantMongoCollection<EnrollmentDocument>,
    private readonly sequences: TenantMongoCollection<SequenceDocument>,
    private readonly env: MongoEnvLike,
  ) {}
  async enrollmentHistory(tenantId: string, studentId: string) {
    return this.enrollments.find({ tenantId, studentId }).sort({ enrolledAt: 1 }).toArray();
  }
  async degreeHistory(tenantId: string, studentId: string) {
    return this.enrollments
      .find({ tenantId, studentId, degree: { $exists: true } })
      .sort({ enrolledAt: 1 })
      .toArray();
  }
  private async enrollment(tenantId: string, studentId: string, session?: ClientSession) {
    return this.enrollments.findOne(
      { tenantId, studentId, status: "ACTIVE" },
      session ? { session } : {},
    ) as Promise<EnrollmentDocument | null>;
  }
  async createFromAdmission(
    tenantId: string,
    input: CreateStudentPersistenceInput,
    programId: string,
  ) {
    const tid = tenant(tenantId),
      existing = await this.getByAdmissionApplicationId(tid, input.admissionApplicationId);
    if (existing) return existing;
    return withTransaction(
      async (session) => {
        const duplicate = await this.students.findOne(
          {
            tenantId: tid,
            $or: [
              { admissionApplicationId: input.admissionApplicationId },
              { admissionNumber: input.admissionNumber },
            ],
          },
          session ? { session } : {},
        );
        if (duplicate) {
          if (duplicate.admissionApplicationId === input.admissionApplicationId) {
            if (duplicate.admissionNumber !== input.admissionNumber)
              throw new ConflictError("admission number does not match the staged student record");
            const activeEnrollment = await this.enrollment(tid, duplicate.id, session ?? undefined);
            if (activeEnrollment) return pair(duplicate, activeEnrollment);
            const now = new Date();
            const enrollment: EnrollmentRecord = {
              id: input.enrollmentId ?? `enrollment_${crypto.randomUUID()}`,
              tenantId: tid,
              studentId: duplicate.id,
              campusId: input.campusId,
              academicYearId: input.academicYearId,
              programId,
              classId: input.classId,
              ...(input.degree ? { degree: input.degree } : {}),
              status: "ACTIVE",
              enrolledAt: new Date(input.confirmedAt),
              createdBy: input.confirmedBy,
              createdAt: now,
              updatedAt: now,
            };
            if (input.sectionId) enrollment.sectionId = input.sectionId;
            if (input.rollNumber) enrollment.rollNumber = input.rollNumber;
            await this.enrollments.insertOne(
              { ...enrollment, _id: enrollment.id },
              session ? { session } : {},
            );
            await this.students.updateOne(
              { tenantId: tid, _id: duplicate.id },
              { $set: { updatedAt: now, status: "ACTIVE", placementStatus: "PLACED" } },
              session ? { session } : {},
            );
            const placedStudent = {
              ...duplicate,
              status: "ACTIVE" as const,
              placementStatus: "PLACED",
              updatedAt: now,
            };
            return pair(placedStudent, enrollment);
          }
          throw new ConflictError("admission number already belongs to a student");
        }
        const sequence = input.registrationNumber
          ? null
          : await this.sequences.findOneAndUpdate(
              {
                tenantId: tid,
                _id: `student-registration:${tid}:${input.academicYearId}`,
              },
              { $inc: { value: 1 }, $setOnInsert: { tenantId: tid } },
              {
                upsert: true,
                returnDocument: "after",
                includeResultMetadata: false,
                ...(session ? { session } : {}),
              },
            );
        const now = new Date(),
          student: StudentRecord = {
            id: input.studentId ?? `student_${crypto.randomUUID()}`,
            tenantId: tid,
            admissionApplicationId: input.admissionApplicationId,
            admissionNumber: input.admissionNumber,
            registrationNumber:
              input.registrationNumber ??
              `REG-${input.academicYearId
                .replace(/[^A-Za-z0-9]/g, "")
                .slice(-8)
                .toUpperCase()}-${String(sequence?.value ?? 1).padStart(5, "0")}`,
            name: input.studentName,
            phone: input.phone,
            guardian: { ...(input.parentName ? { name: input.parentName } : {}) },
            status: "ACTIVE",
            createdBy: input.confirmedBy,
            createdAt: now,
            updatedAt: now,
          };
        if (input.dateOfBirth) student.dateOfBirth = new Date(input.dateOfBirth);
        if (input.gender) student.gender = input.gender;
        if (input.email) student.email = input.email;
        if (input.address) student.address = input.address;
        if (input.parentPhone) student.guardian.phone = input.parentPhone;
        if (input.parentRelation) student.guardian.relation = input.parentRelation;
        const enrollment: EnrollmentRecord = {
          id: input.enrollmentId ?? `enrollment_${crypto.randomUUID()}`,
          tenantId: tid,
          studentId: student.id,
          campusId: input.campusId,
          academicYearId: input.academicYearId,
          programId,
          classId: input.classId,
          ...(input.degree ? { degree: input.degree } : {}),
          status: "ACTIVE",
          enrolledAt: new Date(input.confirmedAt),
          createdBy: input.confirmedBy,
          createdAt: now,
          updatedAt: now,
        };
        if (input.sectionId) enrollment.sectionId = input.sectionId;
        if (input.rollNumber) enrollment.rollNumber = input.rollNumber;
        await this.students.insertOne({ ...student, _id: student.id }, session ? { session } : {});
        await this.enrollments.insertOne(
          { ...enrollment, _id: enrollment.id },
          session ? { session } : {},
        );
        return pair(student, enrollment);
      },
      { env: this.env, context: { tenantId: tid, userId: input.confirmedBy } },
    );
  }
  async getById(tenantId: string, id: string) {
    const tid = tenant(tenantId),
      student = await this.students.findOne({ tenantId: tid, _id: id });
    if (!student) return null;
    const enrollment = await this.enrollments.findOne({
      tenantId: tid,
      studentId: id,
      status: { $in: ["ACTIVE", "ON_BREAK", "FINISHED", "WITHDRAWN"] },
    });
    return enrollment ? pair(student, enrollment) : null;
  }
  async getByAdmissionApplicationId(tenantId: string, applicationId: string) {
    const tid = tenant(tenantId),
      student = await this.students.findOne({
        tenantId: tid,
        admissionApplicationId: applicationId,
      });
    return student ? this.getById(tid, student.id) : null;
  }
  async list(tenantId: string, filter: StudentListFilter = {}) {
    const page = await this.listPage(tenantId, {
      ...filter,
      page: Math.floor((filter.offset ?? 0) / (filter.limit ?? 100)) + 1,
      pageSize: filter.limit ?? 100,
    });
    return page.items;
  }
  async listPage(tenantId: string, filter: StudentListFilter = {}) {
    const tid = tenant(tenantId);
    const overallEnrollmentFilter: TenantFilter<EnrollmentDocument> = {
      tenantId: tid,
      status:
        filter.status === "ACTIVE"
          ? "ACTIVE"
          : { $in: ["ACTIVE", "ON_BREAK", "FINISHED", "WITHDRAWN"] },
    };
    if (filter.campusId) overallEnrollmentFilter.campusId = filter.campusId;
    if (filter.academicYearId) overallEnrollmentFilter.academicYearId = filter.academicYearId;
    const overallEnrollments = await this.enrollments.find(overallEnrollmentFilter).toArray();
    const enrollmentFilter: TenantFilter<EnrollmentDocument> = { ...overallEnrollmentFilter };
    if (filter.batchId) Object.assign(enrollmentFilter, { "degree.batchId": filter.batchId });
    if (filter.semesterNumber)
      Object.assign(enrollmentFilter, { "degree.semesterNumber": filter.semesterNumber });
    if (filter.classId) enrollmentFilter.classId = filter.classId;
    if (filter.sectionId) enrollmentFilter.sectionId = filter.sectionId;
    const enrollments =
      filter.classId || filter.sectionId || filter.batchId || filter.semesterNumber
        ? await this.enrollments.find(enrollmentFilter).toArray()
        : overallEnrollments;
    const page = filter.page ?? 1;
    const pageSize = filter.pageSize ?? 25;
    const sortBy = filter.sortBy ?? "name";
    const sortDirection = filter.sortDirection ?? "ASC";
    const overallStudentIds = overallEnrollments.map((item) => item.studentId);
    const missingSectionStudentIds = overallEnrollments
      .filter((item) => !item.sectionId)
      .map((item) => item.studentId);
    const [overallTotal, overallActive, overallInactive, overallMissingSection] =
      overallStudentIds.length
        ? await Promise.all([
            this.students.countDocuments({ tenantId: tid, _id: { $in: overallStudentIds } }),
            this.students.countDocuments({
              tenantId: tid,
              _id: { $in: overallStudentIds },
              status: "ACTIVE",
            }),
            this.students.countDocuments({
              tenantId: tid,
              _id: { $in: overallStudentIds },
              status: "INACTIVE",
            }),
            missingSectionStudentIds.length
              ? this.students.countDocuments({
                  tenantId: tid,
                  _id: { $in: missingSectionStudentIds },
                  status: "ACTIVE",
                })
              : Promise.resolve(0),
          ])
        : [0, 0, 0, 0];
    const overall = {
      total: overallTotal,
      active: overallActive,
      inactive: overallInactive,
      missingSection: overallMissingSection,
    };
    const terms = degreeOptions(overallEnrollments, filter);
    if (!enrollments.length)
      return {
        degreeOptions: terms,
        items: [],
        overall,
        page,
        pageSize,
        total: 0,
        totalPages: 0,
        sortBy,
        sortDirection,
      };
    const enrollmentByStudent = new Map(enrollments.map((item) => [item.studentId, item]));
    const studentFilter: TenantFilter<StudentDocument> = {
      tenantId: tid,
      _id: { $in: [...enrollmentByStudent.keys()] },
    };
    if (filter.status) studentFilter.status = filter.status;
    if (filter.search) {
      const search = { $regex: escapeRegex(filter.search), $options: "i" };
      if (filter.searchNameOnly) {
        studentFilter.name = search;
      } else {
        const normalizedSearch = filter.search.toLowerCase();
        const rollNumberStudentIds = enrollments
          .filter((enrollment) => enrollment.rollNumber?.toLowerCase().includes(normalizedSearch))
          .map((enrollment) => enrollment.studentId);
        studentFilter.$or = [
          { name: search },
          { registrationNumber: search },
          { admissionNumber: search },
          { phone: search },
          ...(rollNumberStudentIds.length ? [{ _id: { $in: rollNumberStudentIds } }] : []),
        ];
      }
    }
    const total = await this.students.countDocuments(studentFilter);
    const students = await this.students
      .find(studentFilter)
      .sort({ [sortBy]: sortDirection === "ASC" ? 1 : -1, _id: 1 })
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .toArray();
    return {
      items: students.map((student) => pair(student, enrollmentByStudent.get(student.id)!)),
      degreeOptions: terms,
      overall,
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
      sortBy,
      sortDirection,
    };
  }
  async endPlacement(input: ExitInput) {
    const { tenantId, studentId, enrollmentId, changedBy, reason, action } = input;
    await withTransaction(
      async (session) => {
        const opts = session ? { session } : {};
        const now = new Date();
        const closed = await this.enrollments.updateOne(
          {
            tenantId,
            _id: enrollmentId,
            studentId,
            status: "ACTIVE",
            ...(action === "WITHDRAW" ? {} : { "degree.batchId": { $exists: true } }),
          },
          {
            $set: {
              status:
                action === "WITHDRAW" ? "WITHDRAWN" : action === "BREAK" ? "ON_BREAK" : "FINISHED",
              isClassRepresentative: false,
              updatedAt: now,
              exit: { reason, by: changedBy, at: now.toISOString() },
            },
          },
          opts,
        );
        if (!closed.matchedCount)
          throw new ConflictError("Placement changed. Refresh before continuing.");
        const updated = await this.students.updateOne(
          { tenantId, _id: studentId, status: "ACTIVE" },
          { $set: { status: action === "COMPLETE" ? "GRADUATED" : "INACTIVE", updatedAt: now } },
          opts,
        );
        if (!updated.matchedCount) throw new ConflictError("Student status changed.");
      },
      { env: this.env, context: { tenantId, userId: changedBy } },
    );
    const row = await this.getById(tenantId, studentId);
    if (!row) throw new NotFoundError("Student unavailable.");
    return row;
  }
  async changeEnrollment(
    tenantId: string,
    studentId: string,
    input: {
      enrollmentId?: string;
      degree?: EnrollmentRecord["degree"];
      expectedEnrollmentId?: string;
      promotion?: EnrollmentRecord["promotion"];
      resume?: boolean;
      campusId: string;
      academicYearId: string;
      programId: string;
      classId: string;
      sectionId?: string;
      rollNumber?: string;
      registrationNumber?: string;
      changedBy: string;
    },
  ) {
    const tid = tenant(tenantId);
    return withTransaction(
      async (session) => {
        const student = await this.students.findOne(
          { tenantId: tid, _id: studentId },
          session ? { session } : {},
        );
        if (!student) throw new NotFoundError("student was not found");
        const previous = await this.enrollments.findOne(
          { tenantId: tid, studentId, status: input.resume ? "ON_BREAK" : "ACTIVE" },
          session ? { session } : {},
        );
        if (!previous) throw new NotFoundError("active enrollment was not found");
        if (input.expectedEnrollmentId && input.expectedEnrollmentId !== previous.id)
          throw new ConflictError("Placement changed. Refresh before continuing.");
        const now = new Date();
        if (input.registrationNumber) {
          await this.students.updateOne(
            { tenantId: tid, _id: studentId },
            {
              $set: {
                registrationNumber: input.registrationNumber,
                updatedAt: now,
              },
            },
            session ? { session } : {},
          );
        }
        if (input.resume) {
          const update = await this.students.updateOne(
            { tenantId: tid, _id: studentId, status: "INACTIVE" },
            { $set: { status: "ACTIVE", updatedAt: now } },
            session ? { session } : {},
          );
          if (update.matchedCount !== 1) throw new ConflictError("Student status changed.");
          student.status = "ACTIVE";
        }
        const closed = await this.enrollments.updateOne(
          { tenantId: tid, _id: previous.id, status: input.resume ? "ON_BREAK" : "ACTIVE" },
          { $set: { status: input.resume ? "INTERRUPTED" : "COMPLETED", updatedAt: now } },
          session ? { session } : {},
        );
        if (!closed.matchedCount)
          throw new ConflictError("Placement changed. Refresh before continuing.");
        const enrollment: EnrollmentRecord = {
          id: input.enrollmentId ?? `enrollment_${crypto.randomUUID()}`,
          tenantId: tid,
          studentId,
          campusId: input.campusId,
          academicYearId: input.academicYearId,
          programId: input.programId,
          classId: input.classId,
          ...(input.degree ? { degree: input.degree } : {}),
          ...(input.promotion ? { promotion: input.promotion } : {}),
          status: "ACTIVE",
          enrolledAt: now,
          createdBy: input.changedBy,
          createdAt: now,
          updatedAt: now,
        };
        if (input.sectionId) enrollment.sectionId = input.sectionId;
        if (input.rollNumber) enrollment.rollNumber = input.rollNumber;
        await this.enrollments.insertOne(
          { ...enrollment, _id: enrollment.id },
          session ? { session } : {},
        );
        return {
          current: pair(
            input.registrationNumber
              ? {
                  ...student,
                  registrationNumber: input.registrationNumber,
                  updatedAt: now,
                }
              : student,
            enrollment,
          ),
          previousEnrollmentId: previous.id,
        };
      },
      { env: this.env, context: { tenantId: tid, userId: input.changedBy } },
    );
  }
  async updateProfile(tenantId: string, studentId: string, input: UpdateStudentProfile) {
    const tid = tenant(tenantId);
    const existing = await this.getById(tid, studentId);
    if (!existing) throw new NotFoundError("student was not found");
    const now = new Date();
    const set: Record<string, unknown> = {
      name: input.name,
      phone: input.phone,
      "guardian.name": input.guardian.name,
      updatedAt: now,
    };
    const unset: Record<string, ""> = {};
    const optionalFields: Array<[string, unknown]> = [
      ["dateOfBirth", input.dateOfBirth],
      ["gender", input.gender],
      ["email", input.email],
      ["address", input.address],
      ["guardian.phone", input.guardian.phone],
      ["guardian.relation", input.guardian.relation],
    ];
    for (const [field, value] of optionalFields) {
      if (value == null) unset[field] = "";
      else set[field] = value;
    }
    const result = await this.students.updateOne(
      { tenantId: tid, _id: studentId },
      { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
    );
    if (!result.matchedCount) throw new NotFoundError("student was not found");
    const updated = await this.getById(tid, studentId);
    if (!updated) throw new NotFoundError("student was not found");
    return updated;
  }
  async registrationNumberExists(
    tenantId: string,
    registrationNumber: string,
    excludeStudentId?: string,
  ) {
    const filter: TenantFilter<StudentDocument> = {
      tenantId: tenant(tenantId),
      registrationNumber,
    };
    if (excludeStudentId) filter._id = { $ne: excludeStudentId };
    return Boolean(await this.students.findOne(filter));
  }
  async rollNumberExists(
    tenantId: string,
    academicYearId: string,
    sectionId: string,
    rollNumber: string,
    excludeEnrollmentId?: string,
  ) {
    const filter: TenantFilter<EnrollmentDocument> = {
      tenantId: tenant(tenantId),
      academicYearId,
      sectionId,
      rollNumber,
      status: "ACTIVE",
    };
    if (excludeEnrollmentId) filter._id = { $ne: excludeEnrollmentId };
    return Boolean(await this.enrollments.findOne(filter));
  }
  async setRegistrationNumber(tenantId: string, studentId: string, registrationNumber: string) {
    const tid = tenant(tenantId);
    const result = await this.students.updateOne(
      { tenantId: tid, _id: studentId },
      { $set: { registrationNumber, updatedAt: new Date() } },
    );
    if (!result.matchedCount) throw new NotFoundError("student was not found");
  }
  async setRegistrationNumbers(
    tenantId: string,
    values: Array<{ studentId: string; registrationNumber: string }>,
  ) {
    if (!values.length) return;
    const tid = tenant(tenantId);
    const result = await this.students.bulkWrite(
      values.map((value) => ({
        updateOne: {
          filter: { tenantId: tid, _id: value.studentId },
          update: { $set: { registrationNumber: value.registrationNumber, updatedAt: new Date() } },
        },
      })),
    );
    if (result.matchedCount !== values.length)
      throw new NotFoundError("one or more students were not found");
  }
  async setEnrollmentRollNumber(tenantId: string, enrollmentId: string, rollNumber: string) {
    const tid = tenant(tenantId);
    const result = await this.enrollments.updateOne(
      { tenantId: tid, _id: enrollmentId, status: "ACTIVE" },
      { $set: { rollNumber, updatedAt: new Date() } },
    );
    if (!result.matchedCount) throw new NotFoundError("active enrollment was not found");
  }
  async setEnrollmentRollNumbers(
    tenantId: string,
    values: Array<{ enrollmentId: string; rollNumber: string }>,
  ) {
    if (!values.length) return;
    const tid = tenant(tenantId);
    const result = await this.enrollments.bulkWrite(
      values.map((value) => ({
        updateOne: {
          filter: { tenantId: tid, _id: value.enrollmentId, status: "ACTIVE" },
          update: { $set: { rollNumber: value.rollNumber, updatedAt: new Date() } },
        },
      })),
    );
    if (result.matchedCount !== values.length)
      throw new NotFoundError("one or more active enrollments were not found");
  }
  async setClassRepresentative(
    tenantId: string,
    input: {
      campusId: string;
      academicYearId: string;
      classId: string;
      sectionId: string;
      studentId: string;
    },
  ) {
    const tid = tenant(tenantId);
    return withTransaction<StudentWithEnrollment>(
      async (session) => {
        const student = await this.students.findOne(
          { tenantId: tid, _id: input.studentId, status: "ACTIVE" },
          session ? { session } : {},
        );
        const enrollment = await this.enrollments.findOne(
          {
            tenantId: tid,
            studentId: input.studentId,
            campusId: input.campusId,
            academicYearId: input.academicYearId,
            classId: input.classId,
            sectionId: input.sectionId,
            status: "ACTIVE",
          },
          session ? { session } : {},
        );
        if (!student || !enrollment)
          throw new BadRequestError(
            "class representative must be an active student in this section",
          );
        const existingRepresentative = await this.enrollments.findOne(
          {
            tenantId: tid,
            studentId: input.studentId,
            academicYearId: input.academicYearId,
            sectionId: { $ne: input.sectionId },
            status: "ACTIVE",
            isClassRepresentative: true,
          },
          session ? { session } : {},
        );
        if (existingRepresentative)
          throw new ConflictError(
            "This student is already the class representative for another class or section in this academic year.",
          );
        await this.enrollments.updateMany(
          {
            tenantId: tid,
            academicYearId: input.academicYearId,
            sectionId: input.sectionId,
            status: "ACTIVE",
          },
          { $set: { isClassRepresentative: false, updatedAt: new Date() } },
          session ? { session } : {},
        );
        await this.enrollments.updateOne(
          { tenantId: tid, _id: enrollment._id, status: "ACTIVE" },
          { $set: { isClassRepresentative: true, updatedAt: new Date() } },
          session ? { session } : {},
        );
        return pair(student, { ...enrollment, isClassRepresentative: true, updatedAt: new Date() });
      },
      { env: this.env },
    );
  }
}
function runtimeEnv(): MongoEnvLike {
  return (globalThis as unknown as { process?: { env?: MongoEnvLike } }).process?.env ?? {};
}
function hasMongo(env: MongoEnvLike) {
  return Boolean(
    env.MONGODB_URI || env.MONGODB_URI_DEV || env.MONGODB_URI_PROD || env.MONGODB_URI_TEST,
  );
}
export async function createStudentRepository(
  env: MongoEnvLike = runtimeEnv(),
): Promise<StudentRepository> {
  if (!hasMongo(env)) return new InMemoryStudentRepository();
  const connection = await getMongoConnection(env),
    db = connection.client.db(connection.dbName),
    students = db.collection<StudentDocument>("academics_students"),
    enrollments = db.collection<EnrollmentDocument>("academics_enrollments"),
    sequences = db.collection<SequenceDocument>("academics_sequences");
  await students.createIndex({ tenantId: 1, admissionApplicationId: 1 }, { unique: true });
  await students.createIndex({ tenantId: 1, registrationNumber: 1 }, { unique: true });
  await students.createIndex({ tenantId: 1, admissionNumber: 1 }, { unique: true });
  await enrollments.createIndex(
    { tenantId: 1, "degree.batchId": 1, "degree.semesterNumber": 1, status: 1 },
    { partialFilterExpression: { degree: { $exists: true } } },
  );
  // A Lambda cold start must never drop an index that another instance is building.
  await enrollments.createIndex(
    { tenantId: 1, studentId: 1 },
    {
      unique: true,
      partialFilterExpression: { status: "ACTIVE" },
      name: "uq_active_student_enrollment",
    },
  );
  await enrollments.createIndex({
    tenantId: 1,
    studentId: 1,
    academicYearId: 1,
  });
  await enrollments.createIndex(
    { tenantId: 1, academicYearId: 1, sectionId: 1, rollNumber: 1 },
    {
      unique: true,
      name: "uq_active_section_roll_number",
      partialFilterExpression: {
        status: "ACTIVE",
        rollNumber: { $type: "string" },
      },
    },
  );
  await enrollments.createIndex({
    tenantId: 1,
    campusId: 1,
    academicYearId: 1,
    classId: 1,
    sectionId: 1,
  });
  return new MongoStudentRepository(
    createTenantMongoCollection(students),
    createTenantMongoCollection(enrollments),
    createTenantMongoCollection(sequences),
    env,
  );
}
export function studentRepositoryProvider(create: () => Promise<StudentRepository>) {
  let pending: Promise<StudentRepository> | undefined;
  return () => {
    pending ??= create().catch((error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
}
export const studentRepository = studentRepositoryProvider(createStudentRepository);
