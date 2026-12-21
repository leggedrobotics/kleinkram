FROM kleinkram-base AS development

USER root
RUN apt-get update && apt-get install -y curl && \
    curl -fsSL "https://github.com/google/go-containerregistry/releases/download/v0.22.1/go-containerregistry_Linux_x86_64.tar.gz" > crane.tar.gz && \
    echo "0ab7a1d6932a213aed964ce97666c3077fe691c8606413674a8b3e0b9ec4cda0  crane.tar.gz" | sha256sum -c - && \
    tar -zxvf crane.tar.gz -C /usr/local/bin/ crane && \
    rm crane.tar.gz && \
    curl -fsSL "https://github.com/foxglove/mcap/releases/download/releases/mcap-cli/v0.4.0/mcap-linux-amd64" -o /usr/local/bin/mcap && \
    echo "3ace13bc8f0273c69742f25695f7f2df84aed57ddd7c36d5f9a59561dc719fb1  /usr/local/bin/mcap" | sha256sum -c - && \
    chmod +x /usr/local/bin/mcap && \
    /usr/local/bin/mcap --version && \
    apt-get clean && rm -rf /var/lib/apt/lists/*
USER node

WORKDIR /app/queueConsumer

CMD ["pnpm", "start:dev"]


FROM node:22-slim AS build

RUN corepack enable && corepack prepare pnpm@latest --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch

COPY . .
RUN pnpm install -r

RUN pnpm --filter @kleinkram/shared build
RUN pnpm --filter @kleinkram/validation build
RUN pnpm --filter @kleinkram/api-dto build
RUN pnpm --filter @kleinkram/backend-common build
RUN NODE_ENV=production pnpm --filter kleinkram-queue-consumer build
RUN pnpm deploy --filter=kleinkram-queue-consumer --prod --legacy /prod/queueConsumer

FROM node:22-slim AS production

# The worker never runs npm or corepack, so they only add packages to patch.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

RUN apt-get update && apt-get upgrade -y && apt-get install -y curl ca-certificates && \
    # Install Crane \
    curl -fsSL "https://github.com/google/go-containerregistry/releases/download/v0.22.1/go-containerregistry_Linux_x86_64.tar.gz" > crane.tar.gz && \
    echo "0ab7a1d6932a213aed964ce97666c3077fe691c8606413674a8b3e0b9ec4cda0  crane.tar.gz" | sha256sum -c - && \
    tar -zxvf crane.tar.gz -C /usr/local/bin/ crane && \
    rm crane.tar.gz && \
    # Install Mcap \
    curl -fsSL "https://github.com/foxglove/mcap/releases/download/releases/mcap-cli/v0.4.0/mcap-linux-amd64" -o /usr/local/bin/mcap && \
    echo "3ace13bc8f0273c69742f25695f7f2df84aed57ddd7c36d5f9a59561dc719fb1  /usr/local/bin/mcap" | sha256sum -c - && \
    chmod +x /usr/local/bin/mcap && \
    /usr/local/bin/mcap --version && \
    # Cleanup \
    apt-get clean && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=build /app/queueConsumer/dist ./queueConsumer/dist
COPY --from=build /prod/queueConsumer/node_modules ./queueConsumer/node_modules

# Declared last, so that a new commit does not rebuild the layers above.
ARG GIT_COMMIT=""
# Stored with each action runner.
ENV GIT_COMMIT=$GIT_COMMIT
LABEL org.opencontainers.image.revision=$GIT_COMMIT

WORKDIR /app/queueConsumer

CMD ["node", "--require", "./dist/instrumentation.js", "dist/main.js"]
