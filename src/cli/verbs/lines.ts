import { createClient } from "rivetkit/client";

const ACTOR_NAME = process.env.CAIRN_NEBULA_ACTOR ?? "nebula";

const verb = {
	name: "lines",
	description: "lines <trajectory> <topic> -- desire-line ranking, most-walked first",
	run: async (args: string[]): Promise<number> => {
		const [trajectory, topic] = args;
		if (!trajectory || !topic) {
			console.error("usage: cairn lines <trajectory> <topic>");
			return 1;
		}
		const client = createClient(process.env.RIVET_ENDPOINT ?? "http://localhost:6420") as any;
		try {
			const ranking = await client[ACTOR_NAME].getOrCreate([trajectory]).lines(topic);
			for (const line of ranking ?? []) {
				console.log(JSON.stringify(line));
			}
			return 0;
		} catch (err) {
			console.error(`cairn lines: ${err instanceof Error ? err.message : String(err)}`);
			return 1;
		} finally {
			await client.dispose();
		}
	},
};

export default verb;
if (import.meta.main) process.exit(await verb.run(Bun.argv.slice(2)));
