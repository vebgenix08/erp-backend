import * as path from "path";
import { aws_lambda as lambda } from "aws-cdk-lib";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import { Construct } from "constructs";
import type { EnvironmentConfig } from "../config";

export interface ServiceLambdaProps {
  serviceName: string;
  config: EnvironmentConfig;
  environmentVariables?: Record<string, string>;
}

export class ServiceLambda extends Construct {
  public readonly function: lambda.Function;

  constructor(scope: Construct, id: string, props: ServiceLambdaProps) {
    super(scope, id);

    this.function = new NodejsFunction(this, "Function", {
      functionName: `${props.serviceName}-${props.config.environment}`,
      description: `Legacy health handler for ${props.serviceName}`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: "handler",
      entry: path.resolve(process.cwd(), "runtime", "health", "index.ts"),
      depsLockFilePath: path.resolve(process.cwd(), "..", "pnpm-lock.yaml"),
      memorySize: 128,
      timeout: props.config.lambdaTimeout,
      environment: {
        STAGE: props.config.environment,
        SERVICE_NAME: props.serviceName,
        DEPLOY_REGION: props.config.region,
        ...props.environmentVariables,
      },
    });
  }
}
