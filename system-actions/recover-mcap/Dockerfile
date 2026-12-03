# CI passes a kleinkram wheel built from the same commit as the
# `kleinkram-wheel` build context. Built without it, this stage is empty and
# kleinkram is installed from PyPI.
FROM scratch AS kleinkram-wheel

FROM python:3.12-slim

ARG KLEINKRAM_VERSION
ARG TARGETARCH
ARG MCAP_CLI_VERSION=v0.3.0

RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# mcap CLI (doctor, recover)
RUN case "${TARGETARCH}" in \
        "arm64") ARCH="arm64" ;; \
        *) ARCH="amd64" ;; \
    esac && \
    curl -fsSL -o /usr/local/bin/mcap \
        "https://github.com/foxglove/mcap/releases/download/releases/mcap-cli/${MCAP_CLI_VERSION}/mcap-linux-${ARCH}" && \
    chmod +x /usr/local/bin/mcap

RUN --mount=type=bind,from=kleinkram-wheel,target=/kleinkram-wheel \
    pip install --no-cache-dir $(ls /kleinkram-wheel/*.whl 2>/dev/null || echo kleinkram) && \
    if [ -n "$KLEINKRAM_VERSION" ]; then pip install --no-cache-dir kleinkram==$KLEINKRAM_VERSION; fi

COPY ./recover.py /recover.py

ENTRYPOINT ["python3", "/recover.py"]
