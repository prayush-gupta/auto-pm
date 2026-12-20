FROM docker:29-cli@sha256:4e60c31615e83523afbb59773b25d055c0da9edcd5f80a4c6a6eebad49de1a25 AS docker-cli
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
WORKDIR /release
COPY compose.onboarding.yaml workspace/tool-setup-manifest.cjs ./
COPY infra/onboarding/installer.cjs ./
COPY workspace/Dockerfile.ddgs ./workspace/
COPY Dockerfile requirements.txt requirements.lock ./
COPY runner ./runner
COPY workspace/public/retry-json.js ./workspace/public/
COPY workspace/request-budgets.json workspace/runtime-safety-defaults.json workspace/model-capacity-defaults.json workspace/build-release-identity.py ./workspace/
COPY tools/rag_index.py tools/folder_rag.py ./tools/
COPY infra/onboarding/indexer* ./infra/onboarding/
COPY vendor/auto-rag/ ./vendor/auto-rag/
ENTRYPOINT ["node","/release/installer.cjs"]
COPY infra/onboarding/database* ./infra/onboarding/
COPY journey/*.sql ./journey/
COPY workspace/ ./workspace/
COPY infra/runtime-migrations/ ./infra/runtime-migrations/
COPY tools/prepare-runtime-migrations.py ./tools/
RUN sed -i 's/\r$//' infra/onboarding/database-*.sh && chmod 755 infra/onboarding/database-*.sh
