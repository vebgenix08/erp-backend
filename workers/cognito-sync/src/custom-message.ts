export interface CognitoCustomMessageEvent {
  triggerSource: string;
  request: {
    userAttributes?: Record<string, string | undefined>;
    codeParameter: string;
    usernameParameter: string;
  };
  response: {
    emailMessage?: string;
    emailSubject?: string;
    smsMessage?: string;
  };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character] ?? character;
  });
}

export function customizeAdminInvite(
  event: CognitoCustomMessageEvent,
  loginUrl: string,
): CognitoCustomMessageEvent {
  if (event.triggerSource !== "CustomMessage_AdminCreateUser") return event;

  const attributes = event.request.userAttributes ?? {};
  const fullName = attributes.name?.trim();
  const greetingName = fullName ? escapeHtml(fullName) : "there";
  const safeLoginUrl = escapeHtml(loginUrl);
  const username = event.request.usernameParameter;
  const temporaryPassword = event.request.codeParameter;

  event.response.emailSubject = "Your Vebgenix ERP account is ready";
  event.response.emailMessage = [
    `<p>Respected ${greetingName},</p>`,
    "<p>Welcome to your institution's Vebgenix ERP workspace. Your account has been created by your institution administrator.</p>",
    "<h3>Login Credentials</h3>",
    `<p><strong>Username:</strong> ${username}<br/><strong>Temporary Password:</strong> ${temporaryPassword}<br/><strong>Login Portal:</strong> <a href="${safeLoginUrl}">Open the Vebgenix ERP login page</a></p>`,
    "<h3>First-Time Login</h3>",
    "<ol><li>Open the login page using the link above.</li><li>Sign in with your username and temporary password.</li><li>Create a permanent password when prompted.</li><li>Sign in again to access the features assigned to your role.</li></ol>",
    "<p><strong>Important:</strong> This temporary password is for first-time use only. Change it immediately and do not share it with anyone.</p>",
    "<p>If you did not expect this account or have trouble signing in, contact your institution administrator.</p>",
    "<p>We look forward to having you on our platform.</p>",
    "<p>Best regards,<br/>Vebgenix ERP Administration</p>",
  ].join("");

  return event;
}

export async function handler(
  event: CognitoCustomMessageEvent,
): Promise<CognitoCustomMessageEvent> {
  return customizeAdminInvite(event, process.env.LOGIN_URL ?? "https://localhost/login");
}
