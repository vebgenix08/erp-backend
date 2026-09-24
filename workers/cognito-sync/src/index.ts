import type { RequestContext } from "@school-erp/api";
import type {
  completeFirstAdminBootstrap,
  FirstAdminBootstrapServiceDeps,
} from "@school-erp/platform-service";

export interface CognitoPostAuthenticationEvent {
  request: { userAttributes?: Record<string, string | undefined> };
  userName?: string;
}

export interface AuthLifecycleDeps {
  completeBootstrap?: typeof completeFirstAdminBootstrap;
  bootstrapDeps?: FirstAdminBootstrapServiceDeps;
}

function requestContext(event: CognitoPostAuthenticationEvent): RequestContext {
  const attributes = event.request.userAttributes ?? {};
  return {
    requestId: `cognito_post_auth_${crypto.randomUUID()}`,
    path: "cognito:post-authentication",
    method: "POST",
    headers: {},
    query: {},
    params: {},
    body: undefined,
    authContext: {
      source: "jwt-claims",
      authenticatedAt: new Date(),
      user: {
        id: attributes.sub ?? event.userName ?? "unknown",
        email: attributes.email,
        role: "SUPER_ADMIN",
        permissions: ["platform.bootstrap.complete"],
        source: "jwt-claims",
      },
    },
  };
}

export async function handlePostAuthentication<T extends CognitoPostAuthenticationEvent>(
  event: T,
  deps: AuthLifecycleDeps = {},
): Promise<T> {
  const attributes = event.request.userAttributes ?? {};
  const tenantId = attributes["custom:tenantId"]?.trim();
  if (!tenantId || attributes["custom:role"] !== "TENANT_ADMIN") return event;

  const completeBootstrap =
    deps.completeBootstrap ??
    (await import("@school-erp/platform-service")).completeFirstAdminBootstrap;
  await completeBootstrap(
    tenantId,
    { inviteId: event.userName },
    requestContext(event),
    deps.bootstrapDeps,
  );
  return event;
}

export async function handler<T extends CognitoPostAuthenticationEvent>(event: T): Promise<T> {
  const attributes = event.request.userAttributes ?? {};
  if (
    !attributes["custom:tenantId"]?.trim() ||
    attributes["custom:role"] !== "TENANT_ADMIN"
  )
    return event;
  const platform = await import("@school-erp/platform-service");
  await platform.hydratePlatformRuntimeConfig();
  return handlePostAuthentication(event, { completeBootstrap: platform.completeFirstAdminBootstrap });
}
