#!/bin/sh
set -eu
cd "$(dirname "$0")/../../.."
./node_modules/.bin/effect-tsgo tsc -p apps/photos
npm run build:fixtures -w apps/photos
node --test apps/photos/tests/history.test.ts apps/photos/tests/publish.test.ts
