# Backend production release

Production is isolated with the `-prod` suffix and deploys in `ap-south-1` through AWS CDK.

## Release

1. Merge an approved pull request into `main` after the `validate` check passes.
2. Open **Actions → backend-production → Run workflow** and select `main`.
3. Review the synthesized CloudFormation artifact and the `cdk diff` output in the run.
4. Wait for deployment, AppSync ownership verification, and all backend smoke checks to pass.
5. Run the frontend production workflow from its `main` branch. Its contract gate refuses to deploy if the live AppSync schema is incompatible.

Do not start the frontend release while the backend release is still running.

## Rollback

Revert the faulty pull request, merge the revert into `main`, and release `main` again. CDK and Git provide the infrastructure and source history; Lambda aliases are intentionally not created until traffic shifting is introduced. S3 assets are content-hashed, and the production frontend bucket keeps object versions.

## Required GitHub configuration

- Repository variables: `AWS_ACCOUNT_ID`, `AWS_REGION`, `S3_BUCKET_PREFIX`, `COGNITO_DOMAIN_PREFIX`
- Environment secret: `AWS_GITHUB_OIDC_ROLE_ARN`
- Production deployments are permitted only from `main`.

The MongoDB credential belongs in AWS Secrets Manager under `mongodb-prod`. Never store it in GitHub or source control.
