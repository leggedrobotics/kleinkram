# Builds the Kleinkram images that CI pushes, see docs/development/contributing.md.
#
#   CHANNEL=dev docker buildx bake -f docker-bake.hcl --print     # show the resolved targets and tags
#   CHANNEL=latest VERSION=0.68.2 docker buildx bake -f docker-bake.hcl --push
#
# Pass -f: without it, bake also reads docker-compose.yml and merges the local development services into the targets.
#
# Every image is pushed as <namespace>/kleinkram:<service>-<channel>, and additionally as
# <service>-<version> when VERSION is set.

variable "DOCKER_NAMESPACE" {
  default = "rslethz"
}

# `dev` for the dev branch, `latest` for main
variable "CHANNEL" {
  default = "dev"
}

# Release version from package.json; empty skips the version tags
variable "VERSION" {
  default = ""
}

# The frontend bundle contains these URLs, so the frontend image only works for the instance it was built for.
variable "BACKEND_URL" {
  default = ""
}
variable "S3_ENDPOINT" {
  default = ""
}
variable "STATUS_PAGE_URL" {
  default = ""
}
variable "ATTACHMENT_SANDBOX_URL" {
  default = ""
}
variable "GIT_BRANCH" {
  default = ""
}
variable "GIT_COMMIT" {
  default = ""
}

function "tags" {
  params = [service]
  result = compact([
    "${DOCKER_NAMESPACE}/kleinkram:${service}-${CHANNEL}",
    notequal(VERSION, "") ? "${DOCKER_NAMESPACE}/kleinkram:${service}-${VERSION}" : "",
  ])
}

group "default" {
  targets = ["api-server", "queue-consumer", "frontend", "documentation", "artifact-uploader", "lichtblick"]
}

target "api-server" {
  context    = "."
  dockerfile = "docker/backend.Dockerfile"
  target     = "production"
  tags       = tags("api-server")
}

target "queue-consumer" {
  context    = "."
  dockerfile = "docker/queue-consumer.Dockerfile"
  target     = "production"
  tags       = tags("queue-consumer")
}

target "frontend" {
  context    = "."
  dockerfile = "docker/frontend.Dockerfile"
  target     = "production"
  tags       = tags("frontend")
  args = {
    BACKEND_URL                 = BACKEND_URL
    GIT_BRANCH                  = GIT_BRANCH
    GIT_COMMIT                  = GIT_COMMIT
    VITE_S3_ENDPOINT            = S3_ENDPOINT
    VITE_STATUS_PAGE_URL        = STATUS_PAGE_URL
    VITE_ATTACHMENT_SANDBOX_URL = ATTACHMENT_SANDBOX_URL
  }
}

target "documentation" {
  context    = "."
  dockerfile = "docker/docs.Dockerfile"
  target     = "production"
  tags       = tags("docs")
  args = {
    MODE = equal(CHANNEL, "latest") ? "production" : "staging"
  }
}

# Lichtblick for the mission preview; reads BACKEND_URL when the container starts
target "lichtblick" {
  context    = "."
  dockerfile = "docker/lichtblick.Dockerfile"
  target     = "production"
  tags       = tags("lichtblick")
}

target "artifact-uploader" {
  context    = "queueConsumer/src/artifactUpload"
  dockerfile = "Dockerfile"
  tags       = tags("artifact-uploader")
}
