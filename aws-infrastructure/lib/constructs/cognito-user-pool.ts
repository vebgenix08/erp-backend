import { Duration, RemovalPolicy, aws_cognito as cognito } from "aws-cdk-lib";
import { Construct } from "constructs";
import type { EnvironmentConfig } from "../config";

export interface CognitoUserPoolProps {
  config: EnvironmentConfig;
  loginUrl: string;
}

export class CognitoUserPool extends Construct {
  public readonly userPool: cognito.UserPool;
  public readonly userPoolClient: cognito.UserPoolClient;

  constructor(scope: Construct, id: string, props: CognitoUserPoolProps) {
    super(scope, id);
    this.userPool = new cognito.UserPool(this, "UserPool", {
      userPoolName: `userpool-${props.config.environment}`,
      selfSignUpEnabled: false,
      signInAliases: {
        email: true,
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      email:
        props.config.cognitoEmailMode === "SES"
          ? cognito.UserPoolEmail.withSES({
              fromEmail: props.config.sesFromEmail,
              fromName: props.config.sesFromName,
              sesRegion: props.config.region,
              sesVerifiedDomain: props.config.sesVerifiedDomain,
              configurationSetName: props.config.sesConfigurationSetName,
            })
          : cognito.UserPoolEmail.withCognito(),
      userInvitation: {
        emailSubject: "Your Vebgenix ERP account is ready",
        emailBody: [
          "<p>Respected user,</p>",
          "<p>Welcome to your institution's Vebgenix ERP workspace. Your account has been created by your institution administrator.</p>",
          "<h3>Login Credentials</h3>",
          '<p><strong>Username:</strong> {username}<br/><strong>Temporary Password:</strong> {####}<br/><strong>Login Portal:</strong> <a href="' +
            props.loginUrl +
            '">Open the Vebgenix ERP login page</a></p>',
          "<h3>First-Time Login</h3>",
          "<ol><li>Open the login page using the link above.</li><li>Sign in with your username and temporary password.</li><li>Create a permanent password when prompted.</li><li>Sign in again to access the features assigned to your role.</li></ol>",
          "<p><strong>Important:</strong> This temporary password is for first-time use only. Change it immediately and do not share it with anyone.</p>",
          "<p>If you did not expect this account or have trouble signing in, contact your institution administrator.</p>",
          "<p>We look forward to having you on our platform.</p>",
          "<p>Best regards,<br/>Vebgenix ERP Administration</p>",
        ].join(""),
      },
      customAttributes: {
        tenantId: new cognito.StringAttribute({ minLen: 1, maxLen: 128, mutable: true }),
        role: new cognito.StringAttribute({ minLen: 1, maxLen: 64, mutable: true }),
      },
      passwordPolicy: {
        minLength: 12,
        requireDigits: true,
        requireLowercase: true,
        requireSymbols: true,
        requireUppercase: true,
      },
      mfa: props.config.environment === "prod" ? cognito.Mfa.OPTIONAL : cognito.Mfa.OFF,
      mfaSecondFactor: { sms: false, otp: true },
      removalPolicy: props.config.removalPolicy ?? RemovalPolicy.RETAIN,
    });

    this.userPoolClient = this.userPool.addClient("AppClient", {
      userPoolClientName: `app-client-${props.config.environment}`,
      // Role and tenant claims are authorization boundaries. Cognito's default is
      // to let app clients write every standard and custom attribute, which would
      // let a signed-in user change custom:role or custom:tenantId themselves.
      writeAttributes: new cognito.ClientAttributes(),
      authFlows: {
        userPassword: true,
        userSrp: true,
        adminUserPassword: true,
      },
      generateSecret: false,
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(30),
    });

    new cognito.CfnUserPoolGroup(this, "TenantAdminGroup", {
      userPoolId: this.userPool.userPoolId,
      groupName: "TENANT_ADMIN",
      description: "Tenant administrators",
    });

    new cognito.CfnUserPoolGroup(this, "PlatformAdminGroup", {
      userPoolId: this.userPool.userPoolId,
      groupName: "SUPER_ADMIN",
      description: "Vebgenix platform administrators",
    });
  }
}
