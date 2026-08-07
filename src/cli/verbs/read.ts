import { createClient } from "rivetkit/client";
import { resolveTrajectory } from "../../config";

const ACTOR_NAME = process.env.CAIRN_NEBULA_ACTOR ?? "nebula";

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
	name: "read",
	description: "read [<trajectory>] [--topic t] [--kind k] [--since ts] [--limit n] -- print traces, newest last (trajectory optional if ./cairn.toml exists)",
	run: async (args: string[]): Promise<number> => {
		const { positional, flags } = parseFlags(args);
		const trajectory = resolveTrajectory(positional[0]);
		if (!trajectory) {
			console.error("usage: cairn read [<trajectory>] [--topic t] [--kind k] [--since ts] [--limit n]");
			console.error("  (trajectory may be omitted if ./cairn.toml exists -- see `cairn init`)");
			return 1;
		}
		const filter = {
			topic: flags.topic,
			kind: flags.kind,
			sinceTs: flags.since,
			limit: flags.limit !== undefined ? Number(flags.limit) : undefined,
		};
		const client = createClient(process.env.RIVET_ENDPOINT ?? "http://localhost:6420") as any;
		try {
			const traces = await client[ACTOR_NAME].getOrCreate([trajectory]).read(filter);
			for (const trace of traces ?? []) {
				console.log(JSON.stringify(trace));
			}
			return 0;
		} catch (err) {
			console.error(`cairn read: ${err instanceof Error ? err.message : String(err)}`);
			return 1;
		} finally {
			await client.dispose();
		}
	},
};

export default verb;
if (import.meta.main) process.exit(await verb.run(Bun.argv.slice(2)));
