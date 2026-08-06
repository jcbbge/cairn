import { setup } from "rivetkit";
import { hello } from "./actors/hello";
import { nebula } from "./actors/nebula";
import { gate } from "./actors/gate";
import { orchestrator } from "./actors/orchestrator";
import { telemetry } from "./actors/telemetry";

export const registry = setup({
	use: { hello, nebula, gate, orchestrator, telemetry },
});

registry.start();
