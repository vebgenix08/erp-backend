import { aws_iam as iam } from "aws-cdk-lib";
import { Construct } from "constructs";
import type { EnvironmentConfig } from "../config";

export interface GithubOidcRoleProps {
  config: EnvironmentConfig;
  providerArn: string;
}

export class GithubOidcRole extends Construct {
  public readonly role: iam.Role;

  constructor(scope: Construct, id: string, props: GithubOidcRoleProps) {
    super(scope, id);

    const subjects = props.config.githubRepositories.flatMap((repository) =>
      props.config.githubEnvironments.map(
        (environment) => `repo:${repository}:environment:${environment}`,
      ),
    );

    this.role = new iam.Role(this, "Role", {
      roleName: `github-oidc-role-${props.config.environment}`,
      description:
        "GitHub Actions deployment role restricted to approved ERP repositories and environments",
      assumedBy: new iam.FederatedPrincipal(
        props.providerArn,
        {
          StringEquals: {
            "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          },
          StringLike: {
            "token.actions.githubusercontent.com:sub": subjects,
          },
        },
        "sts:AssumeRoleWithWebIdentity",
      ),
    });

    const bootstrapRolePrefix = `arn:aws:iam::${props.config.accountId}:role/cdk-hnb659fds`;
    this.role.addToPolicy(
      new iam.PolicyStatement({
        sid: "AssumeCdkBootstrapRoles",
        actions: ["sts:AssumeRole"],
        resources: [
          `${bootstrapRolePrefix}-deploy-role-${props.config.accountId}-${props.config.region}`,
          `${bootstrapRolePrefix}-file-publishing-role-${props.config.accountId}-${props.config.region}`,
          `${bootstrapRolePrefix}-image-publishing-role-${props.config.accountId}-${props.config.region}`,
          `${bootstrapRolePrefix}-lookup-role-${props.config.accountId}-${props.config.region}`,
        ],
      }),
    );

    this.role.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadDeploymentConfiguration",
        actions: [
          "appsync:GetIntrospectionSchema",
          "appsync:ListResolvers",
          "cloudformation:DescribeStacks",
          "cloudformation:ListStackResources",
          "ssm:GetParameter",
          "sts:GetCallerIdentity",
        ],
        resources: ["*"],
      }),
    );

    this.role.addToPolicy(
      new iam.PolicyStatement({
        sid: "PublishFrontend",
        actions: ["s3:GetBucketLocation", "s3:ListBucket"],
        resources: [`arn:aws:s3:::${props.config.frontendBucketName}`],
      }),
    );
    this.role.addToPolicy(
      new iam.PolicyStatement({
        sid: "PublishFrontendObjects",
        actions: ["s3:DeleteObject", "s3:GetObject", "s3:PutObject"],
        resources: [`arn:aws:s3:::${props.config.frontendBucketName}/*`],
      }),
    );
    this.role.addToPolicy(
      new iam.PolicyStatement({
        sid: "InvalidateFrontendCache",
        actions: ["cloudfront:CreateInvalidation", "cloudfront:GetInvalidation"],
        resources: [`arn:aws:cloudfront::${props.config.accountId}:distribution/*`],
      }),
    );

    if (props.config.environment === "dev") {
      this.role.addToPolicy(
        new iam.PolicyStatement({
          sid: "ReadDevelopmentMigrationSecret",
          actions: ["secretsmanager:GetSecretValue"],
          resources: [
            `arn:aws:secretsmanager:${props.config.region}:${props.config.accountId}:secret:${props.config.secretNames.mongodb}-*`,
          ],
        }),
      );
      this.role.addToPolicy(
        new iam.PolicyStatement({
          sid: "ManageDevelopmentWebPushSecret",
          actions: [
            "secretsmanager:CreateSecret",
            "secretsmanager:DescribeSecret",
            "secretsmanager:GetSecretValue",
            "secretsmanager:PutSecretValue",
          ],
          resources: [
            `arn:aws:secretsmanager:${props.config.region}:${props.config.accountId}:secret:${props.config.secretNames.webPush}-*`,
          ],
        }),
      );
      this.role.addToPolicy(
        new iam.PolicyStatement({
          sid: "VerifyDevelopmentEmailInfrastructure",
          actions: ["ses:GetEmailIdentity", "sqs:GetQueueUrl", "lambda:GetFunction"],
          resources: [
            `arn:aws:ses:${props.config.region}:${props.config.accountId}:identity/${props.config.sesVerifiedDomain}`,
            `arn:aws:sqs:${props.config.region}:${props.config.accountId}:${props.config.emailEventsQueueName}`,
            `arn:aws:sqs:${props.config.region}:${props.config.accountId}:${props.config.emailEventsQueueName}-dlq`,
            `arn:aws:lambda:${props.config.region}:${props.config.accountId}:function:comms-email-events-${props.config.environment}`,
          ],
        }),
      );
      this.role.addToPolicy(
        new iam.PolicyStatement({
          sid: "ListDevelopmentEmailEventMappings",
          actions: ["lambda:ListEventSourceMappings"],
          resources: ["*"],
        }),
      );
    }
  }
}
