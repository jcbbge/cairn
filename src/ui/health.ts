// Health checks for the `cairn ui` strip: engine reachable, runner actually
// serving. Reuses doctor.ts's exported fresh-key probe directly -- "same
// truthfulness law as doctor" per the brief -- rather than re-deriving it:
// getOrCreate() alone only creates the engine-side actor record, it proves
// nothing about a runner being attached; a deliberately nonexistent action
// call distinguishes "no runner" from "runner attached, wrong action name".
import { checkRunnerServingFresh } from "../cli/verbs/doctor";

export type Health = {
	engine: "up" | "down";
	engineDetail: string;
	runner: "up" | "down";
	runnerDetail: string;
	checkedAt: string;
};

async function checkEngine(endpoint: string): Promise<{ up: boolean; detail: string }> {
	const origin = new URL(endpoint).origin;
	try {
		const res = await fetch(origin, { redirect: "manual", signal: AbortSignal.timeout(3000) });
		return { up: res.status < 500, detail: `HTTP ${res.status}` };
	} catch (err) {
		return { up: false, detail: err instanceof Error ? err.message : String(err) };
	}
}

export async function checkHealth(endpoint: string, client: unknown): Promise<Health> {
	const checkedAt = new Date().toISOString();
	const engine = await checkEngine(endpoint);
	if (!engine.up) {
		return {
			engine: "down",
			engineDetail: engine.detail,
			runner: "down",
			runnerDetail: "skipped (engine down)",
			checkedAt,
		};
	}
	const runner = await checkRunnerServingFresh(client);
	return {
		engine: "up",
		engineDetail: engine.detail,
		runner: runner.ok ? "up" : "down",
		runnerDetail: runner.line,
		checkedAt,
	};
}

export function healthEquals(a: Health | null, b: Health): boolean {
	if (!a) return false;
	return a.engine === b.engine && a.runner === b.runner && a.runnerDetail === b.runnerDetail;
}
