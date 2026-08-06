import { createClient } from "rivetkit/client";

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
	name: "watch",
	description: "watch <trajectory> [--topic t] -- stream traces live as they land (push, not polling)",
	run: async (args: string[]): Promise<number> => {
		const { positional, flags } = parseFlags(args);
		const [trajectory] = positional;
		if (!trajectory) {
			console.error("usage: cairn watch <trajectory> [--topic t]");
			return 1;
		}
		const topic = flags.topic;
		const client = createClient(process.env.RIVET_ENDPOINT ?? "http://localhost:6420") as any;
		const conn = client[ACTOR_NAME].getOrCreate([trajectory]).connect();
		return await new Promise<number>((resolve) => {
			let settled = false;
			const finish = async (code: number) => {
				if (settled) return;
				settled = true;
				unsubscribe();
				await conn.dispose();
				await client.dispose();
				resolve(code);
			};
			const unsubscribe = conn.on("trace", (trace: unknown) => {
				const t = trace as { topic?: string };
				if (topic && t?.topic !== topic) return;
				console.log(JSON.stringify(trace));
			});
			conn.onError((err: unknown) => {
				console.error(`cairn watch: ${err instanceof Error ? err.message : String(err)}`);
				void finish(1);
			});
			console.error(`cairn watch: subscribed to ${trajectory}${topic ? ` (topic=${topic})` : ""}, ctrl-c to exit`);
			process.on("SIGINT", () => void finish(0));
		});
	},
};

export default verb;
if (import.meta.main) process.exit(await verb.run(Bun.argv.slice(2)));
