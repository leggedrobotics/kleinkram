#!/usr/bin/env bash
# Builds, starts and stops the CI test stack. See action.yml for the commands.
set -euo pipefail

compose=(docker compose -f docker-compose.testing.yml)
state_dir="${RUNNER_TEMP:-/tmp}/test-stack"
build_log="$state_dir/build.log"
build_exit="$state_dir/build.exit"
ready_timeout=180

wait_for() {
    local name=$1 url=$2 service=$3
    while ! curl -s -f "$url" > /dev/null; do
        if [ "$SECONDS" -ge "$ready_timeout" ]; then
            echo "::error::$name not ready after ${ready_timeout}s"
            "${compose[@]}" logs "$service"
            exit 1
        fi
        sleep 2
    done
    echo "$name is ready after ${SECONDS}s"
}

case "${1:-}" in
    build)
        "${compose[@]}" build
        ;;
    build-background)
        mkdir -p "$state_dir"
        rm -f "$build_exit"
        # The runner keeps a background process alive until the job ends.
        nohup bash -c "${compose[*]} build > '$build_log' 2>&1; echo \$? > '$build_exit'" > /dev/null 2>&1 &
        echo "Building the test stack in the background (log: $build_log)"
        ;;
    wait-for-build)
        SECONDS=0
        while [ ! -f "$build_exit" ]; do
            if [ "$SECONDS" -ge 1200 ]; then
                echo "::error::Background build did not finish within 20 min"
                cat "$build_log"
                exit 1
            fi
            sleep 2
        done
        echo "Waited ${SECONDS}s for the background build"
        echo "::group::Build log"
        cat "$build_log"
        echo "::endgroup::"
        status=$(cat "$build_exit")
        if [ "$status" != "0" ]; then
            echo "::error::Building the test stack failed (exit $status)"
            exit "$status"
        fi
        ;;
    up)
        "${compose[@]}" down -v
        "${compose[@]}" up -d
        SECONDS=0
        wait_for "API" http://localhost:3000/auth/available-providers api-server
        wait_for "Loki" http://localhost:3100/ready loki
        ;;
    logs)
        "${compose[@]}" ps -a
        for service in $("${compose[@]}" config --services); do
            echo "::group::Logs of $service"
            "${compose[@]}" logs --no-color --tail 500 "$service" || true
            echo "::endgroup::"
        done
        ;;
    down)
        "${compose[@]}" down -v --remove-orphans
        docker volume prune -f
        ;;
    *)
        echo "::error::Unknown test-stack command: '${1:-}'"
        exit 2
        ;;
esac
