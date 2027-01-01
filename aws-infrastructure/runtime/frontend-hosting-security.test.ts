import assert from "node:assert/strict";
import test from "node:test";
import { App, RemovalPolicy } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import type { EnvironmentConfig } from "../lib/config";
import { StorageStack } from "../lib/stacks/storage-stack";
import { FrontendHostingStack } from "../lib/stacks/frontend-hosting-stack";

const MANAGED_SECURITY_HEADERS_POLICY_ID = "67f7725c-6f97-4210-82d7-5512b31e9d03";

test("frontend distribution attaches the AWS managed security headers policy", () => {
  const app = new App();
  const stack = new FrontendHostingStack(app, "FrontendSecurityHeadersTest", {
    config: {
      environment: "prod",
      frontendBucketName: "frontend-security-test-bucket",
      removalPolicy: RemovalPolicy.RETAIN,
      accountId: "123456789012",
      region: "ap-south-1",
    } as EnvironmentConfig,
  });

  const distributions = Template.fromStack(stack).findResources("AWS::CloudFront::Distribution");
  const distribution = Object.values(distributions)[0] as {
    Properties: {
      DistributionConfig: {
        DefaultCacheBehavior: { ResponseHeadersPolicyId?: string };
      };
    };
  };
  assert.equal(
    distribution.Properties.DistributionConfig.DefaultCacheBehavior.ResponseHeadersPolicyId,
    MANAGED_SECURITY_HEADERS_POLICY_ID,
  );
});

test("signed image reads use approved ERP origins and keep public access blocked", () => {
  const allowedOrigins = ["https://portal.example.edu"];
  const stack = new StorageStack(new App(), "ProfileImagesStorage", {
    config: {
      documentsBucketName: "private-erp-documents",
      allowedOrigins,
      removalPolicy: RemovalPolicy.RETAIN,
    } as EnvironmentConfig,
  });
  const resources = Template.fromStack(stack).findResources("AWS::S3::Bucket");
  const props = Object.values(resources)[0]?.Properties;
  assert.deepEqual(
    props.CorsConfiguration.CorsRules.map(
      (rule: { AllowedMethods: string[] }) => rule.AllowedMethods,
    ),
    [["PUT", "POST"], ["GET"]],
  );
  for (const rule of props.CorsConfiguration.CorsRules)
    assert.deepEqual(rule.AllowedOrigins, allowedOrigins);
  assert.deepEqual(props.PublicAccessBlockConfiguration, {
    BlockPublicAcls: true,
    BlockPublicPolicy: true,
    IgnorePublicAcls: true,
    RestrictPublicBuckets: true,
  });
});
