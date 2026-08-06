import { setup } from "rivetkit";
import { hello } from "./actors/hello";
import { nebula } from "./actors/nebula";
import { gate } from "./actors/gate";

export const registry = setup({
	use: { hello, nebula, gate },
});

registry.start();
