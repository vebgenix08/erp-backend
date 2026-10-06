import webPush from "web-push";
import type {
  PushNotificationPayload,
  PushSubscriptionRecord,
  WebPushConfiguration,
} from "./push-notifications.model";

export interface WebPushProvider {
  send(
    configuration: WebPushConfiguration,
    subscription: PushSubscriptionRecord,
    payload: PushNotificationPayload,
  ): Promise<void>;
}

export interface WebPushFailure extends Error {
  statusCode?: number;
}

export const webPushProvider: WebPushProvider = {
  async send(configuration, subscription, payload) {
    webPush.setVapidDetails(
      configuration.subject,
      configuration.publicKey,
      configuration.privateKey,
    );
    await webPush.sendNotification(
      {
        endpoint: subscription.endpoint,
        expirationTime: subscription.expirationTime?.getTime() ?? null,
        keys: subscription.keys,
      },
      JSON.stringify(payload),
      { TTL: 60 },
    );
  },
};
