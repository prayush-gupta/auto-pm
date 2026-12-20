FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
RUN apt-get update && apt-get install -y --no-install-recommends python3 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/autopm
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
ENV NODE_PATH=/opt/autopm/node_modules
COPY --chown=node:node . /workspace
WORKDIR /workspace
ARG AUTO_PM_RELEASE_REVISION=development
RUN install -d -o node -g node /projects /corpus \
 && python3 /workspace/build-release-identity.py --root /workspace --output /opt/autopm/runtime-release.json --revision "$AUTO_PM_RELEASE_REVISION"
USER node
ENTRYPOINT ["node"]
CMD ["/workspace/server.cjs"]
