import type { RequestContext } from "@school-erp/api";

export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

export interface PushSubscriptionRecord {
  id: string;
  tenantId: string;
  userId: string;
  endpoint: string;
  endpointHash: string;
  keys: PushSubscriptionKeys;
  expirationTime?: Date;
  createdAt: Date;
  updatedAt: Date;
  lastSuccessfulAt?: Date;
  failureCount: number;
}

export interface RegisterPushSubscriptionInput {
  endpoint: string;
  keys: PushSubscriptionKeys;
  expirationTime?: Date;
}

export interface PushNotificationStatus {
  configured: boolean;
  subscribed: boolean;
  deviceCount: number;
  publicKey?: string;
}

export interface PushNotificationDeliveryResult {
  delivered: number;
  failed: number;
  removed: number;
}

export interface PushNotificationPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export interface PushNotificationServiceContext extends Pick<RequestContext, "authContext"> {
  tenantId: string;
  userId: string;
}

export interface WebPushConfiguration {
  publicKey: string;
  privateKey: string;
  subject: string;
}
