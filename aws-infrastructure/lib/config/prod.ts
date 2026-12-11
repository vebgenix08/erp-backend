import { Duration, RemovalPolicy } from "aws-cdk-lib";
import { RetentionDays } from "aws-cdk-lib/aws-logs";
import type { EnvironmentConfig, EnvironmentInputs } from "./types";

export function buildProdConfig(inputs: EnvironmentInputs): EnvironmentConfig {
  const bucketPrefix = inputs.bucketPrefix ?? inputs.accountId;
  return {
    environment: "prod",
    frontendDomainName: "app.vebgenix.com",
    frontendCertificateArn:
      "arn:aws:acm:us-east-1:095887736360:certificate/0ed57315-e661-4f1a-bcb1-5169c568412a",
    accountId: inputs.accountId,
    region: inputs.region,
    bucketPrefix,
    githubRepositories: inputs.githubRepositories ?? [
      "vebgenix08/erp-backend",
      "vebgenix08/erp-frontend",
    ],
    githubEnvironments: inputs.githubEnvironments ?? ["production"],
    cognitoDomainPrefix: inputs.cognitoDomainPrefix ?? "erp-prod",
    httpApiName: "http-api-prod",
    restApiName: "rest-api-prod",
    graphqlApiName: "graphql-api-prod",
    apiStageName: "prod",
    documentsBucketName: `${bucketPrefix}-documents-prod`,
    frontendBucketName: `${bucketPrefix}-frontend-prod`,
    eventBusName: "events-prod",
    sesConfigurationSetName: "erp-email-prod",
    emailEventsQueueName: "email-events-prod",
    sesFromEmail: "no-reply@vebgenix.com",
    sesFromName: "Vebgenix Educational ERP",
    sesVerifiedDomain: "vebgenix.com",
    cognitoEmailMode: "COGNITO_DEFAULT",
    appSyncWafEnabled: false,
    monitoringAlarmsEnabled: false,
    allowedOrigins: [
      "https://vebgenix.com",
      "https://www.vebgenix.com",
      "https://app.vebgenix.com",
    ],
    lambdaNamePrefix: "",
    secretNames: {
      mongodb: "mongodb-prod",
      razorpay: "razorpay-prod",
      cognito: "cognito-prod",
      webPush: "web-push-prod",
      twilioCredentialEncryption: "twilio-credential-encryption-prod",
    },
    logRetentionDays: RetentionDays.ONE_MONTH,
    lambdaTimeout: Duration.seconds(25),
    lambdaMemorySize: 1024,
    interactiveReservedConcurrency: 0,
    workerReservedConcurrency: 0,
    removalPolicy: RemovalPolicy.RETAIN,
    cdkEnvironment: {
      account: inputs.accountId,
      region: inputs.region,
    },
  };
}
