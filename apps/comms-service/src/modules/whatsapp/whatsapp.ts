import { attendanceDecision, resolvePolicy, parsePolicy, type Policy } from "./attendance-policy";
import { createHash, randomUUID } from "node:crypto";
import { BadRequestError, ConflictError, ForbiddenError } from "@school-erp/errors";
import { createRuntimeEventPublisher, type ParentNoticeEvent } from "@school-erp/events";
import { getCollection, getMongoClient, withTransaction } from "@school-erp/mongodb";
import { internalServiceInvoker } from "@school-erp/service-client";
import type { TwilioMessagingContext } from "../twilio-messaging/twilio-messaging.model";
type Row = {
  _id: string;
  tenantId: string;
  state: string;
  enabled?: boolean;
  grantVersion?: string;
  receiptsSince?: Date;
  absencesSince?: Date;
  attendancePolicies?: Policy[];
  policyVersion?: number;
  automatic?: boolean;
  recipientHash?: string;
  batch?: string;
  scope?: Scope;
  key?: string;
  purgeAt?: Date;
  sequence?: number;
  lastPairAt?: Date;
  sender?: string;
  phone?: string;
  generation?: string;
  requestedBy?: string;
  code?: string;
  expiresAt?: Date;
  updatedAt?: Date;
  kind?: string;
  recipient?: string;
  createdAt?: Date;
};
type Person = {
  start?: string;
  end?: string;
  submitted?: string;
  id: string;
  name: string;
  phone: string;
  detail?: string;
  staff?: boolean;
};
type Receipt = { id: string; receipt: string; amount: number; studentId: string };
type Scope = {
  campusId: string;
  academicYearId: string;
  day: string;
  kind: string;
  search: string;
  paymentId?: string;
  sessionId?: string;
  absentStudentId?: string;
  correctionVersion?: number;
  policy?: Policy;
  policyVersion?: number;
};
const env = (globalThis as unknown as { process: { env: Record<string, string> } }).process.env;
export function whatsAppPhone(input: unknown) {
  const clean = String(input ?? "")
    .trim()
    .replace(/[ ()-]/g, "");
  if (!/^\+?[1-9]\d{7,14}$/.test(clean)) return "";
  return /^[6-9]\d{9}$/.test(clean) ? "91" + clean : clean.replace(/^\+/, "");
}
const mask = (n: string) => (n ? "Ending " + n.slice(-4) : "No valid phone");
const hash = (s: unknown) => createHash("sha256").update(JSON.stringify(s)).digest("hex");
export function selection(input: unknown): Scope {
  const v = input as Scope;
  if (
    !v ||
    !["RECEIPT", "ABSENCE", "BIRTHDAY"].includes(v.kind) ||
    !v.campusId ||
    !v.academicYearId ||
    !/^\d{4}-\d\d-\d\d$/.test(v.day) ||
    !Number.isFinite(Date.parse(v.day)) ||
    new Date(v.day).toISOString().slice(0, 10) !== v.day ||
    (v.search?.length ?? 0) > 100
  )
    throw new BadRequestError("Choose a campus, academic year, message type and date.");
  return {
    campusId: v.campusId,
    academicYearId: v.academicYearId,
    day: v.day,
    kind: v.kind,
    search: v.search?.trim() ?? "",
  };
}
export function requireAdmin(ctx: TwilioMessagingContext) {
  if (
    !ctx.userId ||
    !ctx.tenantId ||
    !["ADMIN", "TENANT_ADMIN"].includes(ctx.authContext.user?.role ?? "")
  )
    throw new ForbiddenError("Tenant administrator access is required.");
}
async function call<T>(service: string, operation: string, payload: Record<string, unknown>) {
  const target = env[service + "_FUNCTION_NAME"];
  if (!target) throw new BadRequestError("Messaging service is unavailable.");
  return internalServiceInvoker().invoke<Record<string, unknown>, T>(target, {
    operation,
    payload,
  });
}
export function compose(tenantId: string, scope: Scope, people: Person[], receipts: Receipt[]) {
  const date = new Date(scope.day).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  const rows =
    scope.kind === "RECEIPT"
      ? receipts.map((payment) => ({
          payment,
          person: people.find((p) => p.id === payment.studentId),
        }))
      : people.map((person) => ({ person, payment: undefined }));
  return rows.flatMap(({ person: p, payment: r }) => {
    if (!p) return [];
    const decision =
      scope.policy && scope.sessionId
        ? attendanceDecision(
            scope.policy,
            scope.day,
            p.start ?? "",
            p.end ?? "",
            p.submitted ?? "",
            scope.sessionId,
          )
        : null;
    if (scope.policy && !decision) return [];
    const phone = whatsAppPhone(p.phone);
    const message = scope.correctionVersion
      ? [
          "*Attendance correction*",
          "",
          "Dear Parent or Guardian,",
          p.name.replace(/\s+/g, " ").trim() +
            "’s attendance for " +
            p.detail +
            " on " +
            date +
            " has been corrected from *Absent* to *Present*.",
          "Please disregard the earlier absence notice for this class.",
        ].join("\n")
      : r
        ? "Payment received for " +
          p.name +
          " on " +
          date +
          ". Amount INR " +
          (r.amount / 100).toFixed(2) +
          ". Receipt " +
          r.receipt +
          " is attached."
        : scope.kind === "ABSENCE"
          ? [
              decision?.delayed
                ? "*Delayed attendance update*"
                : decision?.session
                  ? "*" + decision.session + " attendance notice*"
                  : "*Attendance notice*",
              "",
              "Dear Parent or Guardian,",
              "",
              `${p.name.replace(/\s+/g, " ").trim()} was marked *absent* in the attendance register.`,
              `*Date:* ${date}`,
              `*Class or subject:* ${p.detail?.replace(/\s+/g, " ").trim() || "Scheduled class"}`,
              "",
              "If this is unexpected or the record is incorrect, please contact the class teacher or the office.",
            ].join("\n")
          : "Happy birthday, " + p.name + "! Wishing you a wonderful year ahead.";
    const id = hash([
      tenantId,
      scope.kind,
      r?.id ?? p.id,
      r ? null : scope.day,
      scope.kind === "ABSENCE" ? scope.campusId : null,
      ...(scope.correctionVersion ? ["correction", scope.sessionId, scope.correctionVersion] : []),
      ...(decision?.bucket ? [decision.bucket] : []),
    ]);
    return [
      {
        id,
        key: hash([id, phone, message]),
        person: p.name + (p.staff ? " (Teacher)" : ""),
        recipient: mask(phone),
        phone,
        message,
        studentId: p.id,
        paymentId: r?.id,
        ready: Boolean(phone),
      },
    ];
  });
}
async function messages(tenantId: string, scope: Scope) {
  const payload = { tenantId, ...scope };
  const receipts =
    scope.kind === "RECEIPT" ? await call<Receipt[]>("FINANCE", "MESSAGE_RECEIPTS", payload) : [];
  const [people, staff] = await Promise.all([
    call<Person[]>("ACADEMICS", "MESSAGE_RECIPIENTS", {
      ...payload,
      studentIds: receipts.map((r) => r.studentId),
    }),
    scope.kind === "BIRTHDAY" ? call<Person[]>("IDENTITY", "TEACHING_BIRTHDAYS", payload) : [],
  ]);
  return compose(tenantId, scope, people.concat(staff), receipts);
}
export function currentGrant(link: Row | null, version: string | null) {
  return !!version && link?.enabled === true && link.grantVersion === version;
}

async function grantFor(tenantId: string) {
  const grant = await call<{ version: string | null }>("PLATFORM", "GET_WHATSAPP_GRANT", {
    tenantId,
  });
  return typeof grant?.version === "string" && grant.version ? grant.version : null;
}

export async function tenantWhatsAppEnabled(tenantId: string) {
  const version = await grantFor(tenantId);
  if (!version) return false;
  const links = await getCollection<Row>("comms_wa_links");
  return currentGrant(await links.findOne({ _id: tenantId, tenantId }), version);
}

function inactiveLink(permitted: boolean) {
  return {
    permitted,
    enabled: false,
    autoReceipts: false,
    autoAbsences: false,
    state: "DISCONNECTED",
    available: false,
    deliveries: [],
  };
}

export async function whatsApp(
  field: string,
  args: Record<string, unknown>,
  ctx: TwilioMessagingContext,
) {
  requireAdmin(ctx);
  const { tenantId, userId } = ctx;
  const grantVersion = await grantFor(tenantId);
  if (!grantVersion) {
    if (field === "whatsAppLink") return inactiveLink(false);
    throw new ForbiddenError("WhatsApp access has not been granted to this institution.");
  }
  const [links, jobs] = await Promise.all([
    getCollection<Row>("comms_wa_links"),
    getCollection<Row>("comms_wa_outbox"),
  ]);
  const link = await links.findOne({ _id: tenantId, tenantId });
  if (field !== "setWhatsAppEnabled" && !currentGrant(link, grantVersion)) {
    if (field === "whatsAppLink") return inactiveLink(true);
    throw new ForbiddenError("Enable WhatsApp in notification settings first.");
  }
  const heartbeat = await links.findOne({
    _id: "worker",
    state: "ONLINE",
    updatedAt: { $gt: new Date(Date.now() - 45000) },
  });
  const available = Boolean(heartbeat);
  const now = new Date();
  if (field === "setWhatsAppEnabled") {
    if (typeof args.enabled !== "boolean") throw new BadRequestError("Choose a module status.");
    if (args.enabled) {
      if (currentGrant(link, grantVersion)) return true;
      if (link?.state === "DISCONNECTING" || (link?.generation && link.state !== "DISCONNECTED"))
        throw new ConflictError("Wait until the previous phone disconnects.");
      await links.updateOne(
        { _id: tenantId, tenantId, state: "DISCONNECTED" },
        {
          $set: { enabled: true, grantVersion, requestedBy: userId, updatedAt: now },
          $unset: {
            receiptsSince: 1,
            absencesSince: 1,
            code: 1,
            phone: 1,
            sender: 1,
            generation: 1,
            expiresAt: 1,
          },
        },
        { upsert: true },
      );
    } else {
      await links.updateOne(
        { _id: tenantId, tenantId },
        {
          $set: {
            enabled: false,
            requestedBy: userId,
            updatedAt: now,
            ...(link?.state !== "DISCONNECTED" && link?.generation
              ? { state: "DISCONNECTING" }
              : {}),
          },
          $unset: { phone: 1, code: 1, receiptsSince: 1, absencesSince: 1 },
        },
      );
      await jobs.updateMany(
        { tenantId, state: { $in: ["QUEUED", "SCHEDULED"] } },
        {
          $set: { state: "CANCELLED", purgeAt: new Date(Date.now() + 30 * 86400000) },
          $unset: { payload: 1 },
        },
      );
    }
    return true;
  }
  if (!link?.enabled) {
    throw new ForbiddenError("Enable WhatsApp in notification settings first.");
  }
  if (field === "setWhatsAppAutomation") {
    const { receipts, absences } = args;
    if (typeof receipts !== "boolean" || typeof absences !== "boolean")
      throw new BadRequestError("Choose which notifications to send.");
    const changesPolicy = args.attendancePolicy != null;
    const policy = changesPolicy ? parsePolicy(args.attendancePolicy) : null;
    const policies = (link.attendancePolicies ?? []).filter((p) => p.campusId !== policy?.campusId);
    if (policy) {
      if (
        args.policyVersion !== (link.policyVersion ?? 0) ||
        receipts !== !!link.receiptsSince ||
        absences !== !!link.absencesSince
      )
        throw new ConflictError("Reload the settings before saving this policy.");
      if (!args.inherit) policies.push(policy);
    }
    const disabled = [...(receipts ? [] : ["RECEIPT"]), ...(absences ? [] : ["ABSENCE"])];
    const result = await links.updateOne(
      {
        _id: tenantId,
        tenantId,
        grantVersion,
        enabled: true,
        state: { $ne: "DISCONNECTING" },
        ...(policy
          ? { policyVersion: link.policyVersion ?? { $exists: false }, updatedAt: link.updatedAt }
          : {}),
      },
      {
        $set: {
          updatedAt: now,
          ...(policy
            ? {
                attendancePolicies: policies,
                policyVersion: (link.policyVersion ?? 0) + 1,
                policyChangedBy: userId,
                policyChangedAt: now,
              }
            : {}),
          ...(receipts ? { receiptsSince: link.receiptsSince ?? now } : {}),
          ...(absences ? { absencesSince: link.absencesSince ?? now } : {}),
        },
        ...(disabled.length
          ? {
              $unset: {
                ...(!receipts ? { receiptsSince: 1 as const } : {}),
                ...(!absences ? { absencesSince: 1 as const } : {}),
              },
            }
          : {}),
      },
    );
    if (!result.matchedCount) throw new ConflictError("Refresh the WhatsApp settings.");
    if (disabled.length)
      await jobs.updateMany(
        {
          tenantId,
          automatic: true,
          kind: { $in: disabled },
          state: { $in: ["SCHEDULED", "QUEUED"] },
        },
        { $set: { state: "CANCELLED" }, $unset: { payload: 1 } },
      );
    return true;
  }
  if (field === "whatsAppLink") {
    const active =
      link?.expiresAt &&
      link.expiresAt > now &&
      link.requestedBy === userId &&
      link.state === "PAIRING";
    const deliveries = await jobs
      .find({ tenantId }, { projection: { kind: 1, recipient: 1, state: 1, createdAt: 1 } })
      .sort({ createdAt: -1 })
      .limit(12)
      .toArray();
    return {
      permitted: true,
      enabled: true,
      autoReceipts: !!link.receiptsSince,
      autoAbsences: !!link.absencesSince,
      attendancePolicies: link.attendancePolicies ?? [],
      policyVersion: link.policyVersion ?? 0,
      available,
      state: link?.state ?? "DISCONNECTED",
      sender: link?.sender,
      code: active ? link.code : null,
      expiresAt: active ? link.expiresAt?.toISOString() : null,
      deliveries: deliveries.map((d) => ({ ...d, createdAt: d.createdAt?.toISOString() })),
    };
  }
  if (field === "disconnectWhatsApp") {
    await links.updateOne(
      { _id: tenantId, tenantId },
      {
        $set: { state: "DISCONNECTING", requestedBy: userId, updatedAt: now },
        $unset: { code: 1, phone: 1 },
      },
    );
    await jobs.updateMany(
      { tenantId, state: { $in: ["QUEUED", "SCHEDULED"] } },
      {
        $set: { state: "CANCELLED", purgeAt: new Date(Date.now() + 30 * 86400000) },
        $unset: { payload: 1 },
      },
    );
    return true;
  }
  if (field === "connectWhatsApp") {
    const phone = whatsAppPhone(args.phone);
    if (!available) throw new ConflictError("The WhatsApp connector is offline.");
    if (!phone) throw new BadRequestError("Enter a valid number with country code.");
    if (link && link.state !== "DISCONNECTED" && link.state !== "FAILED")
      throw new ConflictError("Disconnect the existing device first.");
    if (link.lastPairAt && now.getTime() - link.lastPairAt.getTime() < 30000)
      throw new ConflictError("Please wait 30 seconds before pairing again.");
    const row = {
      _id: tenantId,
      tenantId,
      enabled: true,
      grantVersion,
      ...(link.receiptsSince ? { receiptsSince: now } : {}),
      ...(link.absencesSince ? { absencesSince: now } : {}),
      attendancePolicies: link.attendancePolicies ?? [],
      ...(link.policyVersion ? { policyVersion: link.policyVersion } : {}),
      lastPairAt: now,
      state: "REQUESTED",
      phone,
      sender: mask(phone),
      requestedBy: userId,
      updatedAt: now,
      expiresAt: new Date(Date.now() + 120000),
      generation: randomUUID(),
    };
    if (
      !(
        await links.replaceOne(
          { _id: tenantId, tenantId, grantVersion, enabled: true, state: link.state },
          row,
        )
      ).matchedCount
    )
      throw new ConflictError("Refresh the device status.");
    return true;
  }
  const scope = selection(args.input);
  const rows = await messages(tenantId, scope);
  if (field === "whatsAppPreview") {
    const existing = new Set(
      (
        await jobs
          .find(
            {
              tenantId,
              _id: { $in: rows.map((r) => r.id) },
              state: { $nin: ["FAILED", "CANCELLED", "EXPIRED"] },
            },
            { projection: { _id: 1 } },
          )
          .toArray()
      ).map((j) => j._id),
    );
    return rows.map(({ id, key, person, recipient, message, ready }) => ({
      key,
      person,
      recipient,
      message,
      ready,
      sent: existing.has(id),
    }));
  }
  if (field !== "queueWhatsApp" && field !== "queueWhatsAppBatch")
    throw new BadRequestError("Unknown WhatsApp action.");
  if (!available || link?.state !== "CONNECTED" || !link.generation)
    throw new ConflictError("Connect a WhatsApp device first.");
  const selected = reviewed(rows, field === "queueWhatsApp" ? [args.key] : args.keys);
  const count = await schedule(tenantId, userId, scope, link.generation, selected);
  return field === "queueWhatsApp" ? true : count;
}

type Candidate = ReturnType<typeof compose>[number];
const automationField = (kind: string) => (kind === "RECEIPT" ? "receiptsSince" : "absencesSince");

export function automaticSelection(event: ParentNoticeEvent, link: Row | null, now = new Date()) {
  const kind =
    event.type === "finance.payment.recorded.v1" && event.source === "erp.finance"
      ? "RECEIPT"
      : (event.type === "academics.attendance.submitted.v1" ||
            event.type === "academics.attendance.corrected.v1") &&
          event.source === "erp.academics"
        ? "ABSENCE"
        : undefined;
  if (!kind || !event.tenantId || !event.data?.recordId || typeof event.data.recordId !== "string")
    throw new BadRequestError("Unknown parent notification.");
  const since = link?.[automationField(kind)];
  const at = Date.parse(event.occurredAt);
  if (
    !link?.enabled ||
    link.tenantId !== event.tenantId ||
    !link.generation ||
    link.state !== "CONNECTED" ||
    !since ||
    !Number.isFinite(at) ||
    at < since.getTime() ||
    now.getTime() - at >= 3600000 ||
    at > now.getTime() + 60000
  )
    return null;
  const { recordId, campusId, academicYearId, day } = event.data;
  const correctionVersion =
    event.type === "academics.attendance.corrected.v1" ? event.data.correctionVersion : undefined;
  if (
    event.type === "academics.attendance.corrected.v1" &&
    (!Number.isSafeInteger(correctionVersion) || Number(correctionVersion) < 2)
  )
    return null;
  return {
    ...selection({ kind, campusId, academicYearId, day }),
    ...(correctionVersion ? { correctionVersion } : {}),
    ...(kind === "RECEIPT" ? { paymentId: recordId } : { sessionId: recordId }),
  };
}

export function eligibleParents(rows: Candidate[], existing: Set<string>) {
  return rows.filter((r) => r.ready && !existing.has(r.id));
}

export function correctionAllowed(job: Row, row: Candidate, tenantId: string) {
  return (
    job.tenantId === tenantId &&
    job.automatic === true &&
    job.kind === "ABSENCE" &&
    !job.scope?.correctionVersion &&
    job.scope?.absentStudentId === row.studentId &&
    job.recipientHash === hash([tenantId, row.phone]) &&
    ["SUBMITTED", "DELIVERED", "READ"].includes(job.state)
  );
}
export async function scheduleParentNotices(event: ParentNoticeEvent) {
  const tenantId = event.tenantId;
  if (typeof tenantId !== "string" || !tenantId) throw new BadRequestError("Institution required.");
  const links = await getCollection<Row>("comms_wa_links");
  const link = await links.findOne({ _id: tenantId, tenantId });
  const scope = automaticSelection(event, link);
  if (!scope || !link?.generation || !link.requestedBy) return;
  if (!currentGrant(link, await grantFor(tenantId))) return;
  if (scope.kind === "ABSENCE") {
    scope.policy = resolvePolicy(link.attendancePolicies, scope.campusId);
    if (scope.policy.mode === "OFF") return;
    scope.policyVersion = link.policyVersion ?? 0;
  }
  const rows = await messages(tenantId, scope);
  if (!rows.length) return;
  const jobs = await getCollection<Row>("comms_wa_outbox");
  const existing = await jobs.distinct("_id", {
    tenantId,
    _id: { $in: rows.map((row) => row.id) },
    state: { $nin: ["CANCELLED", "EXPIRED", "FAILED"] },
  });
  let eligible = eligibleParents(rows, new Set(existing));
  if (scope.correctionVersion) {
    const previousAlerts = () =>
      jobs
        .find({
          tenantId,
          automatic: true,
          kind: "ABSENCE",
          "scope.campusId": scope.campusId,
          "scope.academicYearId": scope.academicYearId,
          "scope.sessionId": scope.sessionId,
          "scope.day": scope.day,
          "scope.correctionVersion": { $exists: false },
          "scope.absentStudentId": { $in: rows.map((r) => r.studentId) },
        })
        .toArray();
    const previous = await previousAlerts();
    const ids = previous.map((j) => j._id);
    await jobs.updateMany(
      { tenantId, _id: { $in: ids }, state: { $in: ["SCHEDULED", "QUEUED"] } },
      { $set: { state: "CANCELLED" }, $unset: { payload: 1 } },
    );
    if (!scope.policy?.corrections) return;
    const prior = await previousAlerts();
    if (prior.some((j) => j.state === "SENDING"))
      throw new ConflictError("Waiting for the previous notice to finish.");
    eligible = eligible.filter((r) => prior.some((j) => correctionAllowed(j, r, tenantId)));
  }
  for (let offset = 0; offset < eligible.length; offset += 100) {
    await schedule(
      tenantId,
      link.requestedBy,
      scope,
      link.generation,
      eligible.slice(offset, offset + 100),
      new Date(event.occurredAt),
    );
  }
}

async function schedule(
  tenantId: string,
  userId: string,
  scope: Scope,
  generation: string,
  selected: Candidate[],
  triggeredAt?: Date,
) {
  const now = new Date();
  const links = await getCollection<Row>("comms_wa_links");
  const jobs = await getCollection<Row>("comms_wa_outbox");
  const grantVersion = await grantFor(tenantId);
  if (!grantVersion) throw new ForbiddenError("WhatsApp access has been disabled.");
  const publisher = createRuntimeEventPublisher("erp.comms");
  const batch = randomUUID(),
    expiry = new Date((triggeredAt ?? now).getTime() + 3600000);
  const scheduled = selected.map((row, sequence) => ({
    _id: row.id,
    tenantId,
    state: "SCHEDULED",
    generation,
    batch,
    sequence,
    scope: scope.kind === "ABSENCE" ? { ...scope, absentStudentId: row.studentId } : scope,
    ...(triggeredAt ? { automatic: true } : {}),
    key: row.key,
    kind: scope.kind,
    recipient: row.recipient,
    recipientHash: hash([tenantId, row.phone]),
    requestedBy: userId,
    createdAt: now,
    expiresAt: expiry,
    purgeAt: new Date(expiry.getTime() + 30 * 86400000),
  }));
  try {
    await withTransaction(
      async (session) => {
        if (!session) throw new Error("Queue transaction unavailable.");
        const guard = await links.updateOne(
          {
            _id: tenantId,
            tenantId,
            generation,
            grantVersion,
            ...(triggeredAt ? { [automationField(scope.kind)]: { $lte: triggeredAt } } : {}),
            enabled: true,
            state: "CONNECTED",
          },
          { $set: { updatedAt: now } },
          { session },
        );
        if (!guard.matchedCount) throw new ConflictError("The phone link changed. Review again.");
        await jobs.bulkWrite(
          scheduled.map((job) => ({
            replaceOne: {
              filter: {
                _id: job._id,
                tenantId,
                state: { $in: ["FAILED", "CANCELLED", "EXPIRED"] },
              },
              replacement: job,
              upsert: true,
            },
          })),
          { session },
        );
      },
      { client: await getMongoClient() },
    );
  } catch (e) {
    if ((e as { code?: number }).code === 11000)
      throw new ConflictError("A message was already submitted. Refresh the preview.");
    throw e;
  }
  try {
    await publisher.publish({
      id: batch,
      tenantId,
      source: "erp.comms",
      type: "comms.whatsapp.batch.v1",
      occurredAt: now.toISOString(),
      data: {
        ...(scope.policy?.graceMinutes ? { graceSeconds: scope.policy.graceMinutes * 60 } : {}),
        jobs: scheduled.map((j) => ({ id: j._id, batch })),
      },
    });
  } catch {
    await jobs.updateMany(
      { tenantId, batch, state: "SCHEDULED" },
      { $set: { state: "CANCELLED" } },
    );
    throw new ConflictError(
      "Could not schedule the messages. Refresh recent activity before retrying.",
    );
  }
  return scheduled.length;
}

export function reviewed(rows: ReturnType<typeof compose>, keys: unknown) {
  if (
    !Array.isArray(keys) ||
    !keys.length ||
    keys.length > 100 ||
    keys.some((k) => typeof k !== "string") ||
    new Set(keys).size !== keys.length
  )
    throw new BadRequestError("Choose 1 to 100 distinct messages.");
  const byKey = new Map(rows.map((row) => [row.key, row]));
  return keys.map((key) => {
    const row = byKey.get(key);
    if (!row?.ready) throw new ConflictError("Recipient or message changed. Review again.");
    return row;
  });
}

// SQS releases one reviewed item at a time. Re-check current enrolment, phone,
// payment and sender before creating the PDF. A redelivery cannot re-open a job.
export async function releaseWhatsApp(input: { id?: unknown; batch?: unknown }) {
  if (
    typeof input?.id !== "string" ||
    !/^[a-f0-9]{64}$/.test(input.id) ||
    typeof input.batch !== "string" ||
    !input.batch
  )
    throw new BadRequestError("Invalid job reference.");
  const jobs = await getCollection<Row>("comms_wa_outbox");
  const filter = { _id: input.id, batch: input.batch, state: "SCHEDULED" };
  const job = await jobs.findOne(filter);
  if (!job) return;
  const { tenantId, scope, requestedBy, generation } = job;
  const cancel = async () => {
    await jobs.updateOne({ ...filter, tenantId }, { $set: { state: "CANCELLED" } });
  };
  if (!scope || !job.expiresAt || job.expiresAt <= new Date() || !generation || !requestedBy)
    return cancel();
  const links = await getCollection<Row>("comms_wa_links");
  const grantVersion = await grantFor(tenantId);
  if (!grantVersion) return cancel();
  const valid = {
    grantVersion,
    _id: tenantId,
    tenantId,
    enabled: true,
    generation,
    state: "CONNECTED",
    ...(scope.policy ? { policyVersion: scope.policyVersion || { $exists: false } } : {}),
    ...(job.automatic ? { [automationField(scope.kind)]: { $lte: job.createdAt } } : {}),
  };
  if (!(await links.findOne(valid))) return cancel();
  const row = (await messages(tenantId, scope)).find(
    (r) => r.id === job._id && r.key === job.key && r.ready,
  );
  if (!row) return cancel();
  const pdf = row.paymentId
    ? await call<{ fileName: string; base64: string }>("FINANCE", "GET_PORTAL_RECEIPT_PDF", {
        tenantId,
        paymentId: row.paymentId,
        actorId: requestedBy,
        allowedStudentIds: [row.studentId],
        requireSuccessful: true,
      })
    : undefined;
  if (row.paymentId && !pdf?.base64?.startsWith("JVBER"))
    throw new ConflictError("Receipt unavailable.");
  if ((await grantFor(tenantId)) !== grantVersion || !(await links.findOne(valid))) return cancel();
  await jobs.updateOne(
    { ...filter, tenantId, expiresAt: { $gt: new Date() } },
    {
      $set: {
        state: "QUEUED",
        releasedAt: new Date(),
        payload: { phone: row.phone, message: row.message, pdf },
      },
    },
  );
}
