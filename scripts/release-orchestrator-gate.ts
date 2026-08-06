#!/usr/bin/env bun
// Standalone helper invoked as a SEPARATE process by scripts/acceptance.ts.
//
// Exists because there is no CLI verb that can release an orchestrator gate:
// `cairn answer` (src/cli/verbs/answer.ts) only ever targets the `gate` actor
// (client.gate.getOrCreate([trajectory]).answer({questionId, ...})), and the
// orchestrator's own human-gate pause (src/actors/orchestrator.ts) is a
// separate mechanism with its own `answer({gateId, answer, answeredBy})`
// action on the `orchestrator` actor, addressed by a 3-part gateId
// (`<trajectory>::<wave>::<uuid>`) that `trajectoryOfQuestionId` (gate.ts)
// cannot parse. See the WS-F acceptance report, criterion b, for the full
// finding. This script is the closest equivalent to "release the gate from a
// separate shell" that the current codebase actually exposes.
//
// Usage: bun scripts/release-orchestrator-gate.ts <trajectory> <gateId> <answer> <answeredBy>

import { createClient } from "rivetkit/client";

const [trajectory, gateId, answer, answeredBy] = process.argv.slice(2);
if (!trajectory || !gateId || !answer || !answeredBy) {
	console.error(
		"usage: bun scripts/release-orchestrator-gate.ts <trajectory> <gateId> <answer> <answeredBy>",
	);
	process.exit(1);
}

const client = createClient(process.env.RIVET_ENDPOINT ?? "http://localhost:6420") as any;
try {
	const result = await client.orchestrator
		.getOrCreate(["orchestrator", trajectory])
		.answer({ gateId, answer, answeredBy });
	console.log(JSON.stringify(result));
	process.exit(0);
} catch (err) {
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
} finally {
	await client.dispose().catch(() => {});
}
