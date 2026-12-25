#!/usr/bin/env bash
# Run boxery's own shell tests against the Blood port: copies the checkout to a scratch directory, puts the
# port's entry points in place of the Node ones, and runs the given tests there (all of them by default).
#   blood/test.sh [logic/host-output.sh … | proxy.test.mjs …]
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
export PATH=$HOME/.blood/bin:$PATH
if [ -z "${NO_BUILD:-}" ]; then (cd "$ROOT/blood" && mkdir -p bin && blood build boxery.host.main ${BUILD_FLAGS:-} -o bin/boxery); fi
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
(cd "$ROOT" && tar cf - --exclude=./node_modules --exclude=./blood/.blood .) | tar xf - -C "$work"
for s in "$ROOT"/blood/shims/*; do
	n=$(basename "$s")
	case $n in boxery-host) cp "$s" "$work/host/$n" ;; boxery) cp "$s" "$work/controller/$n" ;; boxery-proxy.mjs) cp "$s" "$work/proxy/$n" ;; boxery-mcp.mjs) cp "$s" "$work/mcp/$n" ;; esac
done
if [ -d "$ROOT/node_modules" ]; then ln -s "$ROOT/node_modules" "$work/node_modules"; fi
if [ $# -eq 0 ]; then exec bash "$work/test/shell/run.sh"; fi
rc=0
for t in "$@"; do
	echo "== $t"
	case $t in *.mjs) (cd "$work" && node --test "test/$t") || rc=1 ;; *) (cd "$work" && bash "test/shell/$t") || rc=1 ;; esac
done
exit $rc
