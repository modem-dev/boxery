// Writes host/declarations.blood from backends/index.mjs, so the two can't drift by hand editing.
import { writeFileSync } from "node:fs";
import { BACKENDS } from "../../backends/index.mjs";

const json = JSON.stringify(BACKENDS).replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("$", "$$$$");
writeFileSync(new URL("../host/declarations.blood", import.meta.url), `/// The backend declarations of backends/index.mjs, as JSON. Generated: \`node blood/tools/declarations.mjs\`.
namespace boxery.host

pub const DECLARATIONS: str = "${json}"
`);
