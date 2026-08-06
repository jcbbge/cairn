import { actor } from "rivetkit";

export const hello = actor({
	state: {
		count: 0,
	},

	actions: {
		increment: (c) => {
			c.state.count += 1;
			return c.state.count;
		},

		get: (c) => c.state.count,
	},
});
