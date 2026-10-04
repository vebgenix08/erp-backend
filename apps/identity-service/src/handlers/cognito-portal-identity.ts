import type { PortalIdentityGateway } from "../modules/student-access/student-access.model";

export class CognitoPortalIdentityGateway implements PortalIdentityGateway {
  constructor(
    private userPoolId: string,
    private region?: string,
  ) {}
  private async client() {
    const { CognitoIdentityProviderClient } = await import(
      "@aws-sdk/client-cognito-identity-provider"
    );
    return new CognitoIdentityProviderClient(this.region ? { region: this.region } : {});
  }
  async create(input: Parameters<PortalIdentityGateway["create"]>[0]) {
    const { AdminCreateUserCommand } = await import("@aws-sdk/client-cognito-identity-provider");
    const attributes = [
      { Name: "name", Value: input.displayName },
      { Name: "custom:tenantId", Value: input.tenantId },
      { Name: "custom:role", Value: input.roleCode },
      ...(input.email
        ? [
            { Name: "email", Value: input.email },
            { Name: "email_verified", Value: "true" },
          ]
        : []),
    ];
    const result = await (
      await this.client()
    ).send(
      new AdminCreateUserCommand({
        UserPoolId: this.userPoolId,
        Username: input.username,
        TemporaryPassword: input.temporaryPassword,
        MessageAction: "SUPPRESS",
        UserAttributes: attributes,
      }),
    );
    const subject = result.User?.Attributes?.find((item) => item.Name === "sub")?.Value;
    if (!subject) throw new Error("Cognito did not return the account subject");
    return { username: result.User?.Username ?? input.username, subject };
  }
  async setTemporaryPassword(username: string, temporaryPassword: string) {
    const { AdminSetUserPasswordCommand } = await import(
      "@aws-sdk/client-cognito-identity-provider"
    );
    await (
      await this.client()
    ).send(
      new AdminSetUserPasswordCommand({
        UserPoolId: this.userPoolId,
        Username: username,
        Password: temporaryPassword,
        Permanent: false,
      }),
    );
  }
  async disable(username: string) {
    const { AdminDisableUserCommand } = await import("@aws-sdk/client-cognito-identity-provider");
    await (
      await this.client()
    ).send(new AdminDisableUserCommand({ UserPoolId: this.userPoolId, Username: username }));
  }
  async enable(username: string) {
    const { AdminEnableUserCommand } = await import("@aws-sdk/client-cognito-identity-provider");
    await (
      await this.client()
    ).send(new AdminEnableUserCommand({ UserPoolId: this.userPoolId, Username: username }));
  }
  async delete(username: string) {
    const { AdminDeleteUserCommand } = await import("@aws-sdk/client-cognito-identity-provider");
    await (
      await this.client()
    ).send(new AdminDeleteUserCommand({ UserPoolId: this.userPoolId, Username: username }));
  }
}
