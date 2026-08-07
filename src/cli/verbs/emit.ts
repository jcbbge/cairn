import { createClient } from "rivetkit/client";
import { resolveTrajectory } from "../../config";

type Trace = {
	id: string;
	ts: string;
	star: string;
	topic: string;
	kind: "trace" | "claim" | "finding" | "done";
	body: string;
	weight: number;
};

const ACTOR_NAME = process.env.CAIRN_NEBULA_ACTOR ?? "nebula";
const KINDS = new Set(["trace", "claim", "finding", "done"]);

function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string> } {
	const positional: string[] = [];
	const flags: Record<string, string> = {};
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (a.startsWith("--")) {
			flags[a.slice(2)] = args[++i];
		} else {
			positional.push(a);
		}
	}
	return { positional, flags };
}

const verb = {
	name: "emit",
	description: "emit [<trajectory>] <topic> <kind> <body> [--star s] [--weight w] -- append a trace (trajectory optional if ./cairn.toml exists)",
	run: async (args: string[]): Promise<number> => {
		const { positional, flags } = parseFlags(args);
		// 4 positionals = explicit trajectory; 3 = omitted, fall back to
		// cairn.toml (src/config.ts, walks up from cwd) -- see `cairn init`.
		let trajectory: string | undefined;
		let topic: string | undefined;
		let kind: string | undefined;
		let body: string | undefined;
		if (positional.length >= 4) {
			[trajectory, topic, kind, body] = positional;
		} else {
			[topic, kind, body] = positional;
			trajectory = resolveTrajectory(undefined);
		}
		if (!trajectory || !topic || !kind || body === undefined) {
			console.error("usage: cairn emit [<trajectory>] <topic> <kind> <body> [--star s] [--weight w]");
			console.error("  (trajectory may be omitted if ./cairn.toml exists -- see `cairn init`)");
			return 1;
		}
		if (!KINDS.has(kind)) {
			console.error(`cairn emit: invalid kind "${kind}" (must be one of ${[...KINDS].join(", ")})`);
			return 1;
		}
		const trace: Trace = {
			id: crypto.randomUUID(),
			ts: new Date().toISOString(),
			star: flags.star ?? process.env.CAIRN_STAR ?? process.env.USER ?? "unknown",
			topic,
			kind: kind as Trace["kind"],
			body,
			weight: flags.weight !== undefined ? Number(flags.weight) : 1,
		};
		const client = createClient(process.env.RIVET_ENDPOINT ?? "http://localhost:6420") as any;
		try {
			const result = await client[ACTOR_NAME].getOrCreate([trajectory]).emit(trace);
			console.log(JSON.stringify(result ?? trace));
			return 0;
		} catch (err) {
			console.error(`cairn emit: ${err instanceof Error ? err.message : String(err)}`);
			return 1;
		} finally {
			await client.dispose();
		}
	},
};

export default verb;
if (import.meta.main) process.exit(await verb.run(Bun.argv.slice(2)));
