FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libexpat1 libglib2.0-0 libnss3 libnspr4 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY backend/dist/doubao-account-runner.js /app/runner.js
RUN mkdir -p /profile && chown node:node /profile
USER node
ENV NOWEN_DOUBAO_ISOLATED=1 NOWEN_DOUBAO_RUNNER_PROFILE=/profile NOWEN_DOUBAO_RUNNER_PORT=37922 NOWEN_DOUBAO_CLI_ENTRY=/opt/doubao/doubao
CMD ["node","/app/runner.js"]
