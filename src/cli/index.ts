#!/usr/bin/env bun
import emit from "./verbs/emit";
import read from "./verbs/read";
import watch from "./verbs/watch";
import lines from "./verbs/lines";
import status from "./verbs/status";

type Verb = { name: string; description: string; run: (args: string[]) => Promise<number> };

// WS-C wires ask/answer in here at merge with one import + one map entry each.
const verbs: Record<string, Verb> = {
	emit,
	read,
	watch,
	lines,
	status,
};

function printUsage() {
	console.error("Usage: cairn <verb> [args...]");
	console.error("");
	console.error("Verbs:");
	for (const v of Object.values(verbs)) {
		console.error(`  ${v.name.padEnd(10)} ${v.description}`);
	}
}

async function main(): Promise<number> {
	const [verbName, ...rest] = Bun.argv.slice(2);
	if (!verbName) {
		printUsage();
		return 1;
	}
	if (verbName === "-h" || verbName === "--help") {
		printUsage();
		return 0;
	}
	const verb = verbs[verbName];
	if (!verb) {
		console.error(`cairn: unknown verb "${verbName}"`);
		printUsage();
		return 1;
	}
	return verb.run(rest);
}

if (import.meta.main) process.exit(await main());
