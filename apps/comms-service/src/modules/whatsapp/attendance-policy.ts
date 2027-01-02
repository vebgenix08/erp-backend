import { BadRequestError } from "@school-erp/errors";

export type Policy = {
  campusId: string;
  mode: "OFF" | "FIRST" | "SESSION" | "PERIOD";
  afternoonStart: string;
  graceMinutes: number;
  maxDelayMinutes: number;
  historical: boolean;
  corrections?: boolean;
};
export const defaultPolicy: Policy = {
  campusId: "",
  mode: "FIRST",
  afternoonStart: "",
  graceMinutes: 0,
  maxDelayMinutes: 60,
  historical: false,
};
export function parsePolicy(input: unknown): Policy {
  const p = input as Policy;
  if (
    !p ||
    typeof p.campusId !== "string" ||
    !/^[a-zA-Z0-9_-]{0,128}$/.test(p.campusId) ||
    !["OFF", "FIRST", "SESSION", "PERIOD"].includes(p.mode) ||
    typeof p.afternoonStart !== "string" ||
    ((p.afternoonStart || p.mode === "SESSION") &&
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(p.afternoonStart)) ||
    !Number.isInteger(p.graceMinutes) ||
    p.graceMinutes < 0 ||
    p.graceMinutes > 20 ||
    !Number.isInteger(p.maxDelayMinutes) ||
    p.maxDelayMinutes < 0 ||
    p.maxDelayMinutes > 1440 ||
    typeof p.historical !== "boolean" ||
    (p.corrections != null && typeof p.corrections !== "boolean")
  )
    throw new BadRequestError("Check the attendance policy, checkpoint and delay limits.");
  const { campusId, mode, afternoonStart, graceMinutes, maxDelayMinutes, historical } = p;
  return {
    campusId,
    mode,
    afternoonStart,
    graceMinutes,
    maxDelayMinutes,
    historical,
    corrections: p.corrections === true,
  };
}
export function resolvePolicy(policies: Policy[] = [], campusId: string) {
  return (
    policies.find((p) => p.campusId === campusId) ??
    policies.find((p) => !p.campusId) ??
    defaultPolicy
  );
}
export function attendanceDecision(
  policy: Policy,
  day: string,
  start: string,
  end: string,
  entered: string,
  sessionId: string,
) {
  const time = Date.parse(entered);
  const from = Date.parse(day + "T" + start + "+05:30"),
    to = Date.parse(day + "T" + end + "+05:30");
  if (
    policy.mode === "OFF" ||
    !sessionId ||
    ![time, from, to].every(Number.isFinite) ||
    time < from ||
    to <= from
  )
    return null;
  const delayed =
    time > to + policy.maxDelayMinutes * 60000 ||
    new Date(time + 19800000).toISOString().slice(0, 10) !== day;
  if (delayed && !policy.historical) return null;
  const session =
    policy.mode === "SESSION"
      ? start.slice(0, 5) < policy.afternoonStart
        ? "Morning"
        : "Afternoon"
      : "";
  return { delayed, session, bucket: session || (policy.mode === "PERIOD" ? sessionId : "") };
}
