import { setup } from "rivetkit";
import { hello } from "./actors/hello";
import { nebula } from "./actors/nebula";

export const registry = setup({
	use: { hello, nebula },
});

registry.start();
