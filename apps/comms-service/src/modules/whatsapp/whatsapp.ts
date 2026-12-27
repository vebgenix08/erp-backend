import { createHash, randomUUID } from "node:crypto";
import { BadRequestError, ConflictError, ForbiddenError } from "@school-erp/errors";
import { getCollection } from "@school-erp/mongodb";
import { internalServiceInvoker } from "@school-erp/service-client";
import type { TwilioMessagingContext } from "../twilio-messaging/twilio-messaging.model";
type Row = {
  _id: string;
  tenantId: string;
  state: string;
  enabled?: boolean;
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
type Person = { id: string; name: string; phone: string; detail?: string; staff?: boolean };
type Receipt = { id: string; receipt: string; amount: number; studentId: string };
type Scope = {
  campusId: string;
  academicYearId: string;
  day: string;
  kind: string;
  search: string;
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
    const phone = whatsAppPhone(p.phone);
    const message = r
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
        ? p.name +
          " was marked absent on " +
          date +
          " for " +
          p.detail +
          ". Please contact the office if this is incorrect."
        : "Happy birthday, " + p.name + "! Wishing you a wonderful year ahead.";
    const id = hash([
      tenantId,
      scope.kind,
      r?.id ?? p.id,
      r ? null : scope.day,
      scope.kind === "ABSENCE" ? scope.campusId : null,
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
export async function whatsApp(
  field: string,
  args: Record<string, unknown>,
  ctx: TwilioMessagingContext,
) {
  requireAdmin(ctx);
  const { tenantId, userId } = ctx;
  const [links, jobs] = await Promise.all([
    getCollection<Row>("comms_wa_links"),
    getCollection<Row>("comms_wa_outbox"),
  ]);
  const link = await links.findOne({ _id: tenantId, tenantId });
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
      if (link?.state === "DISCONNECTING")
        throw new ConflictError("Wait until the previous phone disconnects.");
      await links.updateOne(
        { _id: tenantId, tenantId, state: { $ne: "DISCONNECTING" } },
        {
          $set: { enabled: true, requestedBy: userId, updatedAt: now },
          $setOnInsert: { state: "DISCONNECTED" },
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
          $unset: { phone: 1, code: 1 },
        },
      );
      await jobs.updateMany(
        { tenantId, state: "QUEUED" },
        {
          $set: { state: "CANCELLED", purgeAt: new Date(Date.now() + 30 * 86400000) },
          $unset: { payload: 1 },
        },
      );
    }
    return true;
  }
  if (!link?.enabled) {
    if (field === "whatsAppLink")
      return { enabled: false, state: "DISCONNECTED", available: false, deliveries: [] };
    throw new ForbiddenError("Enable WhatsApp in notification settings first.");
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
      enabled: true,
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
      { tenantId, state: "QUEUED" },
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
      !(await links.replaceOne({ _id: tenantId, tenantId, enabled: true, state: link.state }, row))
        .matchedCount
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
              state: { $nin: ["FAILED", "CANCELLED"] },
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
  const row = rows.find((r) => r.key === args.key);
  if (field !== "queueWhatsApp" || !row?.ready)
    throw new ConflictError("Recipient or message changed. Review again.");
  if (!available || link?.state !== "CONNECTED" || !link.generation)
    throw new ConflictError("Connect a WhatsApp device first.");
  const pdf = row.paymentId
    ? await call<{ fileName: string; base64: string }>("FINANCE", "GET_PORTAL_RECEIPT_PDF", {
        tenantId,
        paymentId: row.paymentId,
        actorId: userId,
        allowedStudentIds: [row.studentId],
      })
    : undefined;
  if (row.paymentId && !pdf?.base64) throw new ConflictError("Receipt unavailable.");
  const job = {
    _id: row.id,
    tenantId,
    state: "QUEUED",
    generation: link.generation,
    kind: scope.kind,
    recipient: row.recipient,
    requestedBy: userId,
    createdAt: now,
    expiresAt: new Date(Date.now() + 300000),
    payload: { phone: row.phone, message: row.message, pdf },
  };
  try {
    await jobs.replaceOne({ _id: row.id, tenantId, state: { $in: ["FAILED", "CANCELLED"] } }, job, {
      upsert: true,
    });
  } catch (e) {
    if ((e as { code?: number }).code === 11000)
      throw new ConflictError("Already queued or submitted.");
    throw e;
  }
  return true;
}
