FROM node:24-bookworm-slim
WORKDIR /app
COPY backend/dist/workbuddy-account-runner.js /app/runner.js
RUN mkdir -p /profile && chown node:node /profile
USER node
ENV NOWEN_WORKBUDDY_RUNNER_PROFILE=/profile \
    NOWEN_WORKBUDDY_RUNNER_HOST=0.0.0.0 \
    NOWEN_WORKBUDDY_RUNNER_PORT=37921 \
    NOWEN_WORKBUDDY_CLI_ENTRY=/opt/workbuddy-cli/bin/codebuddy
CMD ["node","/app/runner.js"]
