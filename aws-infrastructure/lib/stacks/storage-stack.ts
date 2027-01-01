import { CfnOutput, RemovalPolicy, Stack, StackProps, aws_s3 as s3 } from "aws-cdk-lib";
import { Construct } from "constructs";
import type { EnvironmentConfig } from "../config";
import { DocumentBucket } from "../constructs/document-bucket";

export interface StorageStackProps extends StackProps {
  config: EnvironmentConfig;
}

export class StorageStack extends Stack {
  public readonly documentsBucket: s3.Bucket;

  constructor(scope: Construct, id: string, props: StorageStackProps) {
    super(scope, id, props);

    const bucket = new DocumentBucket(this, "DocumentsBucket", { config: props.config });
    this.documentsBucket = bucket.bucket;
    // Let the ERP read a signed image into its private browser cache. S3 still
    // checks the signature and object permissions for every request.
    this.documentsBucket.addCorsRule({
      allowedMethods: [s3.HttpMethods.GET],
      allowedOrigins: props.config.allowedOrigins,
      maxAge: 900,
    });

    new CfnOutput(this, "DocumentsBucketName", {
      value: this.documentsBucket.bucketName,
    });

    if (props.config.removalPolicy === RemovalPolicy.DESTROY) {
      new CfnOutput(this, "DocumentsBucketRemovalPolicy", {
        value: "DESTROY",
      });
    }
  }
}
