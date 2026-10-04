import { CfnOutput, Stack, type StackProps, aws_apigateway as apigateway } from "aws-cdk-lib";
import { Construct } from "constructs";
import type { EnvironmentConfig } from "../config";

export interface ApiGatewayStackProps extends StackProps {
  config: EnvironmentConfig;
}

export class ApiGatewayStack extends Stack {
  constructor(scope: Construct, id: string, props: ApiGatewayStackProps) {
    super(scope, id, props);

    const api = new apigateway.RestApi(this, "RestApi", {
      restApiName: `api-${props.config.environment}`,
      description: `Legacy ERP health API for ${props.config.environment}`,
      deployOptions: {
        stageName: props.config.apiStageName,
        metricsEnabled: true,
        loggingLevel: apigateway.MethodLoggingLevel.INFO,
        dataTraceEnabled: false,
      },
      defaultCorsPreflightOptions: {
        allowOrigins: apigateway.Cors.ALL_ORIGINS,
        allowMethods: apigateway.Cors.ALL_METHODS,
      },
    });

    api.root.addResource("health").addMethod(
      "GET",
      new apigateway.MockIntegration({
        integrationResponses: [
          {
            statusCode: "200",
            responseTemplates: {
              "application/json": JSON.stringify({
                ok: true,
                service: "api",
                environment: props.config.environment,
              }),
            },
          },
        ],
        requestTemplates: { "application/json": '{"statusCode": 200}' },
      }),
      { methodResponses: [{ statusCode: "200" }] },
    );

    new CfnOutput(this, "ApiUrl", { value: api.url ?? "pending" });
  }
}
