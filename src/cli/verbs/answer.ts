#!/usr/bin/env bun
// cairn answer <questionId> "<text>" [--by name]
//
// Resolves a suspended `ask`. The trajectory is recovered from the
// `<trajectory>::<uuid>` questionId (see trajectoryOfQuestionId in
// src/actors/gate.ts) so this verb needs no separate --trajectory flag,
// matching the brief's exact CLI signature.

import type { Registry } from "rivetkit";
import { createClient } from "rivetkit/client";
import type { gate } from "../../actors/gate";
import { trajectoryOfQuestionId } from "../../actors/gate";

type GateRegistry = Registry<{ gate: typeof gate }>;

function parseArgs(argv: string[]) {
	const positional: string[] = [];
	let answeredBy = process.env.USER ?? "cli";
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--by") {
			answeredBy = argv[++i];
		} else {
			positional.push(a);
		}
	}
	const [questionId, answer] = positional;
	return { questionId, answer, answeredBy };
}

const verb = {
	name: "answer",
	description: 'cairn answer <questionId> "<text>" [--by name] — resolves a suspended ask',
	run: async (args: string[]): Promise<number> => {
		const { questionId, answer, answeredBy } = parseArgs(args);
		if (!questionId || !answer) {
			console.error('usage: cairn answer <questionId> "<text>" [--by name]');
			return 1;
		}

		let trajectory: string;
		try {
			trajectory = trajectoryOfQuestionId(questionId);
		} catch (err) {
			console.error(err instanceof Error ? err.message : String(err));
			return 1;
		}

		const endpoint = process.env.RIVET_ENDPOINT ?? "http://localhost:6420";
		const client = createClient<GateRegistry>(endpoint);

		try {
			const result = await client.gate
				.getOrCreate([trajectory])
				.answer({ questionId, answer, answeredBy });
			console.log(JSON.stringify(result));
			return 0;
		} catch (err) {
			console.error(err instanceof Error ? err.message : String(err));
			return 1;
		}
	},
};

export default verb;

if (import.meta.main) {
	process.exit(await verb.run(Bun.argv.slice(2)));
}
