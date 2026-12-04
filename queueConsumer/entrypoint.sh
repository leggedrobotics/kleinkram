#!/bin/sh
echo "Start Queue Consumer"
if [ "$DEVBUILD" = "true" ]; then
  echo "Development Build"
  pnpm start:dev &
else
  echo "Production Build"
  node --require ./dist/instrumentation.js dist/main.js &
fi

tail -f /dev/null
