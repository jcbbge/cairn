#!/usr/bin/env bun
// cairn ask <trajectory> <topic> "<question>" [--star s] [--pane id]
//
// Blocks until answered (via the gate actor's nQ suspend/resume — no polling
// here or in the actor), prints the answer, exits 0.
//
// Spawns its own Herdr doorbell bridge (src/herdr/doorbell.ts) for the
// duration of the wait and kills it in `finally` / on signal, per the
// brief's "no orphans" constraint. See ws-c-notes.md for the known
// duplicate-notification quirk when multiple `ask` invocations run
// concurrently against the same trajectory (each spawns its own bridge, and
// the gate broadcasts to every connection, not just the asker's own).

import type { Registry } from "rivetkit";
import { createClient } from "rivetkit/client";
import type { gate } from "../../actors/gate";

type GateRegistry = Registry<{ gate: typeof gate }>;

function parseArgs(argv: string[]) {
	const positional: string[] = [];
	let star = process.env.USER ?? "cli";
	let pane: string | undefined;
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--star") {
			star = argv[++i];
		} else if (a === "--pane") {
			pane = argv[++i];
		} else {
			positional.push(a);
		}
	}
	const [trajectory, topic, question] = positional;
	return { trajectory, topic, question, star, pane };
}

const verb = {
	name: "ask",
	description:
		'cairn ask <trajectory> <topic> "<question>" [--star s] [--pane id] — blocks until answered, prints the answer',
	run: async (args: string[]): Promise<number> => {
		const { trajectory, topic, question, star, pane } = parseArgs(args);
		if (!trajectory || !topic || !question) {
			console.error(
				'usage: cairn ask <trajectory> <topic> "<question>" [--star s] [--pane id]',
			);
			return 1;
		}

		const endpoint = process.env.RIVET_ENDPOINT ?? "http://localhost:6420";
		const client = createClient<GateRegistry>(endpoint);
		const handle = client.gate.getOrCreate([trajectory]);

		const doorbellPath = new URL("../../herdr/doorbell.ts", import.meta.url)
			.pathname;
		const bridge = Bun.spawn(["bun", doorbellPath, trajectory], {
			stdout: "ignore",
			stderr: "inherit",
		});

		let bridgeKilled = false;
		const killBridge = () => {
			if (bridgeKilled) return;
			bridgeKilled = true;
			bridge.kill();
		};
		const onSignal = (code: number) => {
			killBridge();
			process.exit(code);
		};
		process.on("SIGINT", () => onSignal(130));
		process.on("SIGTERM", () => onSignal(143));

		// A second shell needs the questionId to call `cairn answer`. `ask`'s
		// own return value only carries the final answer, so a short-lived
		// `.connect()` + `.on("opened")` subscription (push-based, not a poll)
		// surfaces it to stderr the moment this question opens, then tears
		// down — this connection is not the doorbell (that's a separate,
		// longer-lived bridge process) and isn't needed for the rest of the
		// wait.
		const idConn = handle.connect();
		let idConnDisposed = false;
		const disposeIdConn = () => {
			if (idConnDisposed) return;
			idConnDisposed = true;
			void idConn.dispose();
		};
		const stopWatchingId = idConn.on(
			"opened",
			(q: { id: string; star: string; question: string }) => {
				if (q.star === star && q.question === question) {
					console.error(`questionId: ${q.id}`);
					stopWatchingId();
					disposeIdConn();
				}
			},
		);
		// Must be connected (not merely `.on()`-subscribed locally) before the
		// `ask` call below can broadcast "opened" — otherwise this subscription
		// isn't live server-side yet and misses the broadcast entirely.
		await idConn.ready;

		try {
			const result = await handle.ask({
				star,
				topic,
				question,
				options: pane ? { pane } : undefined,
			});
			console.log(result.answer);
			return 0;
		} finally {
			stopWatchingId();
			disposeIdConn();
			killBridge();
		}
	},
};

export default verb;

if (import.meta.main) {
	process.exit(await verb.run(Bun.argv.slice(2)));
}
