import type { UserStatus } from "@school-erp/types";

export type { UserStatus };

export interface UserRecord {
  id: string;
  tenantId: string;
  authUserId?: string | undefined;
  email?: string | undefined;
  loginId?: string | undefined;
  principalType?: "STAFF" | "STUDENT" | "PARENT" | undefined;
  principalId?: string | undefined;
  name: string;
  status: UserStatus;
  createdAt: Date;
  updatedAt: Date;
  deactivatedAt?: Date | undefined;
}

export interface UserCreateInput {
  authUserId?: string | undefined;
  email?: string | undefined;
  loginId?: string | undefined;
  principalType?: "STAFF" | "STUDENT" | "PARENT" | undefined;
  principalId?: string | undefined;
  name: string;
  status?: UserStatus | undefined;
}

export interface UserUpdateInput {
  authUserId?: string | undefined;
  email?: string | undefined;
  loginId?: string | undefined;
  principalType?: "STAFF" | "STUDENT" | "PARENT" | undefined;
  principalId?: string | undefined;
  name?: string | undefined;
  status?: UserStatus | undefined;
  deactivatedAt?: Date | undefined;
}
export interface UserPageFilter {
  search?: string;
  status?: UserStatus;
  page?: number;
  pageSize?: number;
}
export interface UserPage {
  items: UserRecord[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
