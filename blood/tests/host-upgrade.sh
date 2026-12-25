#!/usr/bin/env bash
# test/shell/linux/host-upgrade.sh for the port: the same script and assertions, with two parts of its setup
# changed. Its "broken release" edits the Node host's source, so here the entry point misbehaves instead (and
# migrates the store the same way); and a checkout has no program until it is built, so a stub compiler
# provides this one. Run it through test.sh: blood/test.sh ../../blood/tests/host-upgrade.sh
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
out=$ROOT/test/shell/linux/host-upgrade-blood.sh
node - "$ROOT/test/shell/linux/host-upgrade.sh" "$out" <<'JS'
const fs = require("node:fs");
const [from, to] = process.argv.slice(2);
let s = fs.readFileSync(from, "utf8");
const change = (a, b) => { if (!s.includes(a)) throw new Error(`host-upgrade.sh changed: no ${a}`); s = s.replace(a, () => b); };
change("I=$tmp/install; H=$I/host/boxery-host\n", `I=$tmp/install; H=$I/host/boxery-host
mkdir -p "$I/blood/bin"; cp "$SRC/blood/bin/boxery" "$I/blood/bin/"
printf '#!/bin/sh\\necho "$*" >>"%s/blood.log"\\nfor a in "$@"; do last=$a; done\\ncp "%s" "$last"\\n' "$tmp" "$SRC/blood/bin/boxery" >"$tmp/bin/blood"
chmod +x "$tmp/bin/blood"
`);
const lines = s.split("\n");
const first = lines.findIndex((l) => l.startsWith('edit "$tmp/origin/host/cli.mjs"'));
const last = lines.findLastIndex((l) => l.startsWith('edit "$tmp/origin/host/boxery-leases.mjs"'));
const kept = lines.slice(first, last + 1).filter((l) => !l.startsWith("edit "));
lines.splice(first, last + 1 - first, ...kept,
	`edit "$tmp/origin/host/boxery-host" '# Everything else is' 'if [ "\${1:-}" = ls ]; then conf=\${BOXERY_CONF:-$HOME/.config/boxery}
	node -e '"'"'const {DatabaseSync}=require("node:sqlite");const [c,n]=process.argv.slice(1);const d=new DatabaseSync(c+"/leases.db");if(d.prepare("PRAGMA user_version").get().user_version<n)d.exec("ALTER TABLE vms ADD COLUMN zone TEXT; CREATE TABLE broken_release (x); PRAGMA user_version="+n)'"'"' "$conf" NEXT
	echo "{\\"v2\\":true}" >"$conf/tokens.json"; mkdir -p "$conf/edge"; echo "{}" >"$conf/edge/v2.json"; : >"$conf/broken.ran"; echo "broken release" >&2; exit 1
fi
# Everything else is'`,
	'sed -i "s/ NEXT$/ $next/" "$tmp/origin/host/boxery-host"');
s = lines.join("\n");
change('echo "host-upgrade: $pass', `[[ $(grep -c '^build boxery.host.main --release' "$tmp/blood.log") == 3 && -x $I/blood/bin/boxery ]] && ok "each new version is built" || bad "builds: $(cat "$tmp/blood.log")"
echo "host-upgrade: $pass`);
fs.writeFileSync(to, s);
JS
bash "$out"
