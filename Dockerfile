FROM docker@sha256:050be9f76fef6484506bdafa3ff56fe4632d37dbc0c6ae961cf85be06a89da1a AS docker-cli
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS opencode
WORKDIR /opt/opencode
RUN npm pack --ignore-scripts --silent opencode-linux-x64-baseline@1.19.6 \
 && node -e "const bytes=require('node:fs').readFileSync('opencode-linux-x64-baseline-1.19.6.tgz'); const digest=require('node:crypto').createHash('sha512').update(bytes).digest('base64'); if(digest!=='514i1cj8ZGcgQKXg3EqAe2YVV5ID7EK3u6LuIqsSPhpVnWDwWjiJejYzhOWHbRMYpfbVbt6DHabs9BUbwHn7zg==')process.exit(1)" \
 && tar -xzf opencode-linux-x64-baseline-1.19.6.tgz package/bin/opencode

FROM python:3.12-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b AS runner-runtime
WORKDIR /app
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY requirements.txt requirements.lock ./
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir -r requirements.txt && useradd -u 10001 -m runner && mkdir /data && chown runner /data
COPY runner ./runner
COPY workspace/public/retry-json.js ./workspace/public/
COPY workspace/request-budgets.json workspace/runtime-safety-defaults.json workspace/model-capacity-defaults.json workspace/build-release-identity.py ./workspace/
ARG AUTO_PM_RELEASE_REVISION=development
RUN python workspace/build-release-identity.py --root /app --output /app/runtime-release.json --revision "$AUTO_PM_RELEASE_REVISION"
USER 10001
ENV AUTO_PM_DB=/data/runner.db PYTHONDONTWRITEBYTECODE=1
CMD ["python","-m","runner.serve"]

FROM runner-runtime AS onboarding-runner
COPY --from=opencode /opt/opencode/package/bin/opencode /usr/local/bin/opencode
RUN test "$(opencode --version)" = "1.19.6"

FROM runner-runtime AS runner
