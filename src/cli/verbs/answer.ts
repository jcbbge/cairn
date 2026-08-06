#!/usr/bin/env bun
// cairn answer <questionId> "<text>" [--by name]
//
// Resolves a suspended `ask`. Two distinct gate mechanisms share this one
// operator surface (fixes the WS-F acceptance report's 3b finding):
//   - gate.ts's own nQ: id shape `<trajectory>::<uuid>` (2 parts), answered
//     via client.gate.getOrCreate([trajectory]).answer(...).
//   - src/actors/orchestrator.ts's own human-gate: id shape
//     `<trajectory>::<wave>::<uuid>` (3 parts), answered via
//     client.orchestrator.getOrCreate(["orchestrator", trajectory]).answer(...)
//     (mirrors scripts/release-orchestrator-gate.ts, the standalone helper
//     this verb replaces).
// Trajectory itself is guaranteed never to contain "::" (gate.ts's own
// trajectoryOfQuestionId already relies on this), so splitting on "::" and
// counting segments disambiguates the two mechanisms without any extra flag.

import type { Registry } from "rivetkit";
import { createClient } from "rivetkit/client";
import type { gate } from "../../actors/gate";
import type { orchestrator } from "../../actors/orchestrator";

type CairnRegistry = Registry<{ gate: typeof gate; orchestrator: typeof orchestrator }>;

type ParsedId =
	| { kind: "gate"; trajectory: string }
	| { kind: "orchestrator"; trajectory: string; wave: number };

function parseId(id: string): ParsedId {
	const parts = id.split("::");
	if (parts.length === 2) {
		return { kind: "gate", trajectory: parts[0] };
	}
	if (parts.length === 3) {
		const wave = Number(parts[1]);
		if (!Number.isInteger(wave)) {
			throw new Error(`cairn answer: malformed orchestrator gate id "${id}" (bad wave segment)`);
		}
		return { kind: "orchestrator", trajectory: parts[0], wave };
	}
	throw new Error(
		`cairn answer: malformed id "${id}" (expected <trajectory>::<uuid> from a gate ask, or <trajectory>::<wave>::<uuid> from an orchestrator gate)`,
	);
}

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
	description: 'cairn answer <questionId> "<text>" [--by name] — resolves a suspended ask (gate.ts or an orchestrator gate)',
	run: async (args: string[]): Promise<number> => {
		const { questionId, answer, answeredBy } = parseArgs(args);
		if (!questionId || !answer) {
			console.error('usage: cairn answer <questionId> "<text>" [--by name]');
			return 1;
		}

		let parsed: ParsedId;
		try {
			parsed = parseId(questionId);
		} catch (err) {
			console.error(err instanceof Error ? err.message : String(err));
			return 1;
		}

		const endpoint = process.env.RIVET_ENDPOINT ?? "http://localhost:6420";
		const client = createClient<CairnRegistry>(endpoint);

		try {
			const result =
				parsed.kind === "gate"
					? await client.gate
						.getOrCreate([parsed.trajectory])
						.answer({ questionId, answer, answeredBy })
					: await client.orchestrator
						.getOrCreate(["orchestrator", parsed.trajectory])
						.answer({ gateId: questionId, answer, answeredBy });
			console.log(JSON.stringify(result));
			return 0;
		} catch (err) {
			console.error(err instanceof Error ? err.message : String(err));
			return 1;
		} finally {
			await client.dispose().catch(() => {});
		}
	},
};

export default verb;

if (import.meta.main) {
	process.exit(await verb.run(Bun.argv.slice(2)));
}
