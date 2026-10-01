import { CfnOutput, RemovalPolicy, Stack, type StackProps, aws_iam as iam } from "aws-cdk-lib";
import { Construct } from "constructs";

export class GithubOidcProviderStack extends Stack {
  public readonly provider: iam.OpenIdConnectProvider;

  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    this.provider = new iam.OpenIdConnectProvider(this, "GithubActionsProvider", {
      url: "https://token.actions.githubusercontent.com",
      clientIds: ["sts.amazonaws.com"],
    });
    const providerResource = this.provider.node.defaultChild as iam.CfnOIDCProvider;
    providerResource.applyRemovalPolicy(RemovalPolicy.RETAIN);

    new CfnOutput(this, "GithubOidcProviderArn", {
      value: this.provider.openIdConnectProviderArn,
    });
  }
}
