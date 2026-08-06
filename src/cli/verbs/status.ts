import { createClient } from "rivetkit/client";
import { checkRunnerServingFresh } from "./doctor";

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

// d021, reproduced live: a FIXED probe key (this file's own
// "__cairn_status_probe__", before this fix) can get permanently poisoned
// by stuck-sqlite engine state after certain restart sequences
// (actor_ready_timeout / no_envoys / "transaction coordinator is closed"
// forever, only cleared by a full .data wipe) -- so this exact check could
// report "down" forever even while the substrate worked fine on every other
// key. `cairn doctor`'s checkRunnerServingFresh (src/cli/verbs/doctor.ts)
// probes a brand-new random key every call instead, so this class of
// false-down report cannot recur; status now shares that same probe rather
// than keeping its own fixed-key copy.
async function checkRunner(client: any): Promise<{ up: boolean; detail: string }> {
	const result = await checkRunnerServingFresh(client);
	return { up: result.ok, detail: result.line };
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
				trajectories: "run `cairn top` for a live list (indexed trajectories only -- see its own note)",
			}),
		);
		return 0;
	},
};

export default verb;
if (import.meta.main) process.exit(await verb.run(Bun.argv.slice(2)));
