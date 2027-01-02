// Device pairing adapted from OpenWA-OTP (see OPENWA-LICENSE).
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  proto,
} from "@whiskeysockets/baileys";
import pino from "pino";
import { MongoClient } from "mongodb";
import { join, resolve } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import { homedir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import process from "node:process";
import console from "node:console";
import dns from "node:dns";
import { deliver, hasGrant, stillAbsent } from "./delivery.mjs";
const { WA_MONGO_URI, WA_STAGE } = process.env;
if (!WA_MONGO_URI || WA_STAGE !== "dev")
  throw Error("Use the development WhatsApp connector configuration.");
process.umask(0o077);
const root = resolve(homedir(), ".vebgenix", "whatsapp-dev");
await mkdir(root, { recursive: true, mode: 0o700 });
// Optional process-local DNS resolver for development networks without SRV support.
const resolvers = process.env.WA_DNS_SERVERS?.split(",")
  .map((s) => s.trim())
  .filter(Boolean);
if (resolvers?.length) dns.setServers(resolvers);
const client = new MongoClient(WA_MONGO_URI, {
  maxPoolSize: 4,
  serverSelectionTimeoutMS: 12000,
  ...(resolvers?.length
    ? {
        family: 4,
        lookup: (host, options, done) => {
          dns.resolve4(host, (error, ips) => {
            if (error) return done(error);
            if (options.all)
              return done(
                null,
                ips.map((address) => ({ address, family: 4 })),
              );
            done(null, ips[0], 4);
          });
        },
      }
    : {}),
});
await client.connect();
const db = client.db("comms-service_dev");
// The development connector has no AWS credentials. Read only the two
// effective platform permissions before pairing and again before sending.
const entitlements = client.db("platform-service_dev").collection("platform_tenant_entitlements");
async function permitted(row) {
  if (!row?.grantVersion) return false;
  const records = await entitlements
    .find(
      { tenantId: row.tenantId, featureCode: { $in: ["WHATSAPP", "COMMUNICATIONS"] } },
      { projection: { tenantId: 1, featureCode: 1, status: 1, updatedAt: 1 } },
    )
    .toArray();
  return hasGrant(row, records);
}
const links = db.collection("comms_wa_links"),
  jobs = db.collection("comms_wa_outbox");
await jobs.createIndex({ tenantId: 1, createdAt: -1 });
await jobs.createIndex({ state: 1, createdAt: 1 });
await jobs.createIndex({ purgeAt: 1 }, { expireAfterSeconds: 0 });
const owner = randomUUID(),
  sessions = new Map();
const pathFor = (row) =>
  join(
    root,
    createHash("sha256")
      .update(JSON.stringify([row.tenantId, row.generation]))
      .digest("hex"),
  );
const logger = pino({ level: "silent" });
let running = true;
async function heartbeat() {
  const now = new Date();
  const lease = await links.findOneAndUpdate(
    { _id: "worker", $or: [{ owner }, { updatedAt: { $lt: new Date(Date.now() - 45000) } }] },
    { $set: { owner, state: "ONLINE", updatedAt: now } },
    { upsert: true, returnDocument: "after" },
  );
  if (lease?.owner !== owner) throw Error("Another connector owns this lease.");
}
await heartbeat();
async function update(row, state, extra = {}) {
  await links.updateOne(
    {
      _id: row._id,
      tenantId: row.tenantId,
      generation: row.generation,
      enabled: true,
      state: { $ne: "DISCONNECTING" },
    },
    {
      $set: { state, updatedAt: new Date(), ...extra },
      ...(state === "PAIRING" ? {} : { $unset: { code: 1, phone: 1 } }),
    },
  );
}
async function stop(row) {
  const active = sessions.get(row.tenantId);
  sessions.delete(row.tenantId);
  if (active?.socket) {
    try {
      if (row.state === "DISCONNECTING") await active.socket.logout();
    } catch {
      /* The phone can revoke a disconnected session. */
    }
    await active.socket.end(undefined).catch(() => {});
  }
  await rm(pathFor(row), { recursive: true, force: true });
  await links.updateOne(
    { _id: row._id, tenantId: row.tenantId, generation: row.generation },
    {
      $set: { state: "DISCONNECTED", updatedAt: new Date() },
      $unset: { phone: 1, code: 1, sender: 1, expiresAt: 1 },
    },
  );
}
async function connect(row) {
  const { state, saveCreds } = await useMultiFileAuthState(pathFor(row));
  if (!state.creds.registered && !row.phone) {
    await update(row, "FAILED");
    return;
  }
  const socket = makeWASocket({
    auth: state,
    logger,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
    browser: ["Ubuntu", "Chrome", "22.04"],
  });
  socket.ev.on("messages.update", async (changes) => {
    for (const { key, update } of changes) {
      if (!key.fromMe || !key.id) continue;
      const read = update.status === proto.WebMessageInfo.Status.READ;
      if (!read && update.status !== proto.WebMessageInfo.Status.DELIVERY_ACK) continue;
      try {
        await jobs.updateOne(
          {
            tenantId: row.tenantId,
            generation: row.generation,
            providerId: key.id,
            state: { $in: read ? ["SUBMITTED", "DELIVERED"] : ["SUBMITTED"] },
          },
          {
            $set: read
              ? { state: "READ", readAt: new Date() }
              : { state: "DELIVERED", deliveredAt: new Date() },
          },
        );
      } catch {
        console.warn("Could not record WhatsApp acknowledgement.");
      }
    }
  });
  const active = { socket, ready: false, generation: row.generation, requested: false };
  sessions.set(row.tenantId, active);
  socket.ev.on("creds.update", async () => {
    if (sessions.get(row.tenantId) === active) await saveCreds();
  });
  socket.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (sessions.get(row.tenantId) !== active) return;
    try {
      if (connection === "close") {
        sessions.delete(row.tenantId);
        if (lastDisconnect?.error?.output?.statusCode === DisconnectReason.loggedOut) {
          await stop(row);
          return;
        }
        if (active.ready || state.creds.registered) await update(row, "RECONNECTING");
        else await update(row, "FAILED");
        return;
      }
      if (connection === "open") {
        const number = socket.user?.id?.split(":")[0]?.split("@")[0];
        if (!number || (row.phone && number !== row.phone)) {
          await stop({ ...row, state: "DISCONNECTING" });
          return;
        }
        active.ready = true;
        await update(row, "CONNECTED", { sender: "Ending " + number.slice(-4) });
        return;
      }
      if (qr && !state.creds.registered && !active.requested && row.state === "REQUESTED") {
        active.requested = true;
        const code = await socket.requestPairingCode(row.phone);
        if (sessions.get(row.tenantId) === active && !active.ready)
          await update(row, "PAIRING", { code, expiresAt: new Date(Date.now() + 60000) });
      }
    } catch {
      await update(row, "FAILED");
    }
  });
}
async function tick() {
  await heartbeat();
  const now = new Date();
  await jobs.updateMany(
    { state: { $in: ["QUEUED", "SCHEDULED"] }, expiresAt: { $lte: now } },
    {
      $set: { state: "EXPIRED", purgeAt: new Date(Date.now() + 30 * 86400000) },
      $unset: { payload: 1 },
    },
  );
  await jobs.updateMany(
    { state: "SENDING", expiresAt: { $lte: now } },
    {
      $set: { state: "UNKNOWN", purgeAt: new Date(Date.now() + 30 * 86400000) },
      $unset: { payload: 1 },
    },
  );
  for (const row of await links
    .find({ _id: { $ne: "worker" }, state: { $ne: "DISCONNECTED" } })
    .toArray()) {
    if (row._id !== row.tenantId || !row.generation) continue;
    if (row.enabled && !(await permitted(row))) {
      await links.updateOne(
        { _id: row._id, tenantId: row.tenantId, generation: row.generation },
        {
          $set: { enabled: false, state: "DISCONNECTING" },
          $unset: { code: 1, phone: 1, receiptsSince: 1, absencesSince: 1 },
        },
      );
      await jobs.updateMany(
        {
          tenantId: row.tenantId,
          generation: row.generation,
          state: { $in: ["QUEUED", "SCHEDULED"] },
        },
        {
          $set: { state: "CANCELLED", purgeAt: new Date(Date.now() + 30 * 86400000) },
          $unset: { payload: 1 },
        },
      );
      await stop({ ...row, state: "DISCONNECTING" });
      continue;
    }
    if (
      row.enabled !== true ||
      row.state === "DISCONNECTING" ||
      row.state === "FAILED" ||
      (["PAIRING", "REQUESTED"].includes(row.state) && row.expiresAt <= now)
    ) {
      await stop(row);
      continue;
    }
    const active = sessions.get(row.tenantId);
    if (!active) {
      await connect(row);
      continue;
    }
    if (!active.ready || active.generation !== row.generation || row.state !== "CONNECTED")
      continue;
    if (row.nextSendAt && row.nextSendAt > new Date()) continue;
    const job = await jobs.findOneAndUpdate(
      {
        tenantId: row.tenantId,
        generation: row.generation,
        state: "QUEUED",
        expiresAt: { $gt: now },
      },
      { $set: { state: "SENDING" } },
      { sort: { createdAt: 1 }, returnDocument: "after" },
    );
    if (!job) continue;
    const fresh = await links.findOneAndUpdate(
      {
        _id: row._id,
        tenantId: row.tenantId,
        enabled: true,
        state: "CONNECTED",
        generation: job.generation,
        $or: [{ nextSendAt: { $exists: false } }, { nextSendAt: { $lte: new Date() } }],
      },
      { $set: { nextSendAt: new Date(Date.now() + 12000) } },
      { returnDocument: "after" },
    );
    const claim = { _id: job._id, tenantId: row.tenantId, state: "SENDING" };
    let allowed;
    try {
      allowed =
        (await permitted(fresh)) &&
        (await stillAbsent(job, fresh, client.db("academics-service_dev")));
    } catch (error) {
      // Only pre-send failures can be retried without risking duplicate delivery.
      await jobs.updateOne(claim, {
        $set: { state: (job.checkAttempts ?? 0) < 3 ? "QUEUED" : "FAILED" },
        $inc: { checkAttempts: 1 },
        ...((job.checkAttempts ?? 0) >= 3 ? { $unset: { payload: 1 } } : {}),
      });
      throw error;
    }
    const state = allowed
      ? await deliver(job, fresh, active.socket, async (providerId) => {
          await jobs.updateOne(claim, {
            $set: {
              state: "SUBMITTED",
              providerId,
              sentAt: new Date(),
              purgeAt: new Date(Date.now() + 30 * 86400000),
            },
            $unset: { payload: 1 },
          });
        })
      : "CANCELLED";
    if (state === "SUBMITTED") continue;
    await jobs.updateOne(
      { _id: job._id, tenantId: row.tenantId, state: "SENDING" },
      { $set: { state, purgeAt: new Date(Date.now() + 30 * 86400000) }, $unset: { payload: 1 } },
    );
  }
}
for (const name of ["SIGINT", "SIGTERM"])
  process.on(name, () => {
    running = false;
  });
console.log("Development connector ready");
try {
  while (running) {
    try {
      await tick();
    } catch (error) {
      if (
        ![
          "MongoNetworkError",
          "MongoNetworkTimeoutError",
          "MongoServerSelectionError",
          "MongoNotConnectedError",
        ].includes(error?.name)
      )
        throw error;
      console.warn("Connector disconnected. Retrying after a database network error.");
      await wait(6000);
    }
    await wait(2000);
  }
} finally {
  for (const entry of sessions.values()) await entry.socket.end(undefined).catch(() => {});
  await links.deleteOne({ _id: "worker", owner });
  await client.close();
}
