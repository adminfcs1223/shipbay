#!/bin/sh
# The deploy tool takes at most 64 KB, so index.ts, receiving.ts, billing.ts and today.ts go up without comments and spacing.
# fork.ts goes up as it is. The .ts files here are the source; change those, run this, deploy what lands in $1.
cd "$(dirname "$0")" && for f in index receiving billing today photo; do npx --prefix "${ESBUILD:-/home/claude/build}" esbuild "$PWD/$f.ts" --minify-whitespace --minify-syntax --charset=utf8 --target=esnext --log-level=error > "$1/$f.ts"; done
