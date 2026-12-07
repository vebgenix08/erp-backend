import { CfnOutput, Stack, StackProps, aws_secretsmanager as secretsmanager } from "aws-cdk-lib";
import { Construct } from "constructs";
import type { EnvironmentConfig } from "../config";

export interface SecretsStackProps extends StackProps {
  config: EnvironmentConfig;
}

export class SecretsStack extends Stack {
  public readonly mongodbSecret: secretsmanager.CfnSecret;
  public readonly razorpaySecret: secretsmanager.CfnSecret;
  public readonly cognitoSecret: secretsmanager.CfnSecret;
  public readonly webPushSecret: secretsmanager.CfnSecret;
  public readonly twilioCredentialEncryptionSecret: secretsmanager.CfnSecret;

  constructor(scope: Construct, id: string, props: SecretsStackProps) {
    super(scope, id, props);

    this.mongodbSecret = new secretsmanager.CfnSecret(this, "MongoDbSecret", {
      name: props.config.secretNames.mongodb,
      description: "Placeholder secret for MongoDB connection details",
    });

    this.razorpaySecret = new secretsmanager.CfnSecret(this, "RazorpaySecret", {
      name: props.config.secretNames.razorpay,
      description: "Placeholder secret for Razorpay credentials",
    });

    this.cognitoSecret = new secretsmanager.CfnSecret(this, "CognitoSecret", {
      name: props.config.secretNames.cognito,
      description: "Placeholder secret for Cognito integration values",
    });

    this.webPushSecret = new secretsmanager.CfnSecret(this, "WebPushSecret", {
      name: props.config.secretNames.webPush,
      description: "VAPID key pair used for signed browser push notifications",
    });

    this.twilioCredentialEncryptionSecret = new secretsmanager.CfnSecret(
      this,
      "TwilioCredentialEncryptionSecret",
      {
        name: props.config.secretNames.twilioCredentialEncryption,
        description: "Environment-specific encryption key for tenant Twilio credentials",
        generateSecretString: {
          passwordLength: 64,
          excludePunctuation: true,
        },
      },
    );

    new CfnOutput(this, "MongoDbSecretName", { value: props.config.secretNames.mongodb });
    new CfnOutput(this, "RazorpaySecretName", { value: props.config.secretNames.razorpay });
    new CfnOutput(this, "CognitoSecretName", { value: props.config.secretNames.cognito });
    new CfnOutput(this, "WebPushSecretName", { value: props.config.secretNames.webPush });
    new CfnOutput(this, "TwilioCredentialEncryptionSecretName", {
      value: props.config.secretNames.twilioCredentialEncryption,
    });
  }
}
