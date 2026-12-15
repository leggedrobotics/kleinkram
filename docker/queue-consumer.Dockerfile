FROM kleinkram-base AS development

USER root
RUN apt-get update && apt-get install -y curl && \
    curl -sL "https://github.com/google/go-containerregistry/releases/download/v0.19.1/go-containerregistry_Linux_x86_64.tar.gz" > crane.tar.gz && \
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

RUN apt-get update && apt-get install -y curl ca-certificates && \
    # Install Crane \
    curl -sL "https://github.com/google/go-containerregistry/releases/download/v0.19.1/go-containerregistry_Linux_x86_64.tar.gz" > crane.tar.gz && \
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

WORKDIR /app/queueConsumer

CMD ["node", "--require", "./dist/instrumentation.js", "dist/main.js"]
