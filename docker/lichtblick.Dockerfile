# Lichtblick (https://github.com/lichtblick-suite/lichtblick, MPL-2.0) for the
# mission Preview tab. Built from a pinned commit with one patch: the embedded
# app asks Kleinkram for a token and sends it to Kleinkram's layout API.
#
# The API address is set when the container starts (BACKEND_URL), so the image
# works for every Kleinkram instance.

FROM node:22 AS build

# v1.31.0
ARG LICHTBLICK_COMMIT=a6c0f86d7e050132df0f0b3717ad5f3ea917bafb

WORKDIR /src
RUN git init --quiet . \
    && git remote add origin https://github.com/lichtblick-suite/lichtblick.git \
    && git fetch --quiet --depth 1 origin "${LICHTBLICK_COMMIT}" \
    && git checkout --quiet FETCH_HEAD

COPY docker/lichtblick/post-message-auth-provider.patch /tmp/
RUN git apply /tmp/post-message-auth-provider.patch

RUN corepack enable && yarn install --immutable

# Replaced by entrypoint.sh
ENV API_URL=__KLEINKRAM_LICHTBLICK_API_URL__
RUN yarn run web:build:prod \
    && grep -rq "__KLEINKRAM_LICHTBLICK_API_URL__" web/.webpack

FROM caddy:2.5.2-alpine AS production
WORKDIR /src
COPY --from=build /src/web/.webpack ./
COPY docker/lichtblick/entrypoint.sh /entrypoint.sh

EXPOSE 8080
ENTRYPOINT ["/bin/sh", "/entrypoint.sh"]
CMD ["caddy", "file-server", "--listen", ":8080"]
