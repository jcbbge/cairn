import { createClient } from "rivetkit/client";

const ACTOR_NAME = process.env.CAIRN_NEBULA_ACTOR ?? "nebula";

async function checkEngine(endpoint: string): Promise<{ up: boolean; detail: string }> {
	const origin = new URL(endpoint).origin;
	try {
		const res = await fetch(origin, { redirect: "manual", signal: AbortSignal.timeout(3000) });
		return { up: res.status < 500, detail: `${origin} -> HTTP ${res.status}` };
	} catch (err) {
		return { up: false, detail: err instanceof Error ? err.message : String(err) };
	}
}

// getOrCreate()/resolve() only create the actor's engine-side record -- that succeeds
// even with zero runners registered for ACTOR_NAME. The only way to prove a runner is
// actually attached is to send it an action and read the error code: the engine replies
// group=guard code=actor_wake_retries_exceeded when no runner ever claims the actor
// (confirmed empirically against this engine), vs group=actor code=action_not_found
// once a runner picks it up and the action name itself is what's wrong. The action name
// used here doesn't need to exist -- either way, the response tells us whether a runner
// answered.
async function checkRunner(client: any): Promise<{ up: boolean; detail: string }> {
	try {
		await client[ACTOR_NAME]
			.getOrCreate(["__cairn_status_probe__"], { signal: AbortSignal.timeout(4000) })
			.action({ name: "__cairn_status_probe_action__", args: [] });
		return { up: true, detail: `actor "${ACTOR_NAME}" answered an action call` };
	} catch (err) {
		const code = (err as { code?: string })?.code;
		if (code === "action_not_found") {
			return { up: true, detail: `actor "${ACTOR_NAME}" has a runner attached (probe action, as expected, not found)` };
		}
		return { up: false, detail: err instanceof Error ? err.message : String(err) };
	}
}

const verb = {
	name: "status",
	description: "status -- engine reachable? runner reachable? exits non-zero if the engine is down",
	run: async (_args: string[]): Promise<number> => {
		const endpoint = process.env.RIVET_ENDPOINT ?? "http://localhost:6420";
		const engine = await checkEngine(endpoint);
		if (!engine.up) {
			console.log(JSON.stringify({ engine: "down", detail: engine.detail }));
			return 1;
		}
		const client = createClient(endpoint) as any;
		let runner: { up: boolean; detail: string };
		try {
			runner = await checkRunner(client);
		} finally {
			await client.dispose();
		}
		console.log(
			JSON.stringify({
				engine: "up",
				engineDetail: engine.detail,
				runner: runner.up ? "up" : "down",
				runnerDetail: runner.detail,
				actor: ACTOR_NAME,
				trajectories: "unavailable via public client API (no list method on ActorAccessor) -- see ws-e-notes.md",
			}),
		);
		return 0;
	},
};

export default verb;
if (import.meta.main) process.exit(await verb.run(Bun.argv.slice(2)));
