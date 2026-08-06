import { setup } from "rivetkit";
import { hello } from "./actors/hello";

export const registry = setup({
	use: { hello },
});

registry.start();
