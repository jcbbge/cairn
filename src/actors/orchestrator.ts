// WS-H orchestrator actor (Cairn) — a workflow-backed durable runner for a
// multi-wave star plan. Composes the landed nebula/gate/star primitives; it
// never coordinates star-to-star (that's still traces-only) and never
// modifies them. Waves are checkpointed workflow steps; the human gate
// between waves is native workflow queue suspension (ctx.queue.next), not a
// call into gate.ts's own action-level nQ (see ws-h-notes.md "gate-release
// design" for why: gate.ts's ask() suspends via a plain awaited actor
// action, which is not itself a replay-checkpointed primitive, so routing
// the orchestrator's own restart-critical pause through it would risk a
// second question being minted on any step retry/replay). `answer()` below
// is shaped like gate.ts's answer() (same per-question dynamic queue-name
// convention, same AnswerPayload shape) so `cairn answer` could be extended
// to target an orchestrator gate at merge without changing its wire shape.
import { actor, event } from "rivetkit";
import { workflow } from "rivetkit/workflow";
import { RollbackError } from "@rivetkit/workflow-engine";
import type { Trace } from "../schema";
import {
	spawnStar,
	getStarProcessId,
	type SpawnAgent,
} from "../adapter/star";

export type WaveStarSpec = {
	agent: SpawnAgent;
	prompt: string;
	cwd?: string;
};

export type WaveSpec = {
	stars: WaveStarSpec[];
};

export type OrchestratorInput = {
	trajectory: string;
	waves: WaveSpec[];
	rivetEndpoint?: string;
	/** Herdr pane to route this plan's gate notifications/token to (see
	 * src/herdr/doorbell.ts's --orchestrator coverage). No pane means no
	 * token is ever set, matching how a plain gate.ts ask() with no
	 * options.pane behaves. */
	herdrPaneId?: string;
};

export type GateRecord = {
	id: string;
	wave: number;
	question: string;
	ts: string;
	open: boolean;
	pane?: string;
};

export type AnswerPayload = {
	answer: string;
	answeredBy: string;
	ts: string;
};

type WaveResult = {
	starIds: string[];
	results: Record<string, Trace>;
};

type OrchestratorState = {
	trajectory: string;
	waves: WaveSpec[];
	rivetEndpoint?: string;
	herdrPaneId?: string;
	gates: Record<string, GateRecord>;
};

function nebulaActorName(): string {
	return process.env.CAIRN_NEBULA_ACTOR ?? "nebula";
}

function telemetryActorName(): string {
	return process.env.CAIRN_TELEMETRY_ACTOR ?? "telemetry";
}

// Mirrors gate.ts's `q:<questionId>` per-question dynamic queue-name
// convention exactly, just under a `gate:` prefix scoped to this actor's own
// queue namespace (never declared in a static `queues:` schema, for the same
// reason gate.ts omits one — this lets both `c.queue.send` and
// `ctx.queue.next` accept any dynamic string name).
function gateQueueName(gateId: string): string {
	return `gate:${gateId}`;
}

function newGateId(trajectory: string, wave: number): string {
	return `${trajectory}::${wave}::${crypto.randomUUID()}`;
}

async function emitTrace(
	client: any,
	trajectory: string,
	input: { star: string; topic: string; kind: Trace["kind"]; body: string; weight?: number },
): Promise<void> {
	await client[nebulaActorName()]
		.getOrCreate([trajectory])
		.emit({
			star: input.star,
			topic: input.topic,
			kind: input.kind,
			body: input.body,
			weight: input.weight ?? 1,
		})
		.catch(() => {});
}

// Usage signals star.ts's own event stream already carries (never something
// star.ts is asked to add): pi headless's `turn_end.message.usage`
// (confirmed empirically, 2026-08-06: `{type:"turn_end",message:{usage:
// {totalTokens,cost:{total}}}}`) and sandbox-agent's ACP trace bodies
// (`{sender,payload}`) — either the final `payload.result.usage.totalTokens`
// or an intermediate `usage_update` update carrying `update.cost.amount`
// (see ws-d-notes.md's captured transcript).
function extractUsage(trace: Trace): { tokens?: number; costUsd?: number } | null {
	let body: any;
	try {
		body = JSON.parse(trace.body);
	} catch {
		return null;
	}

	if (body?.type === "turn_end" && body?.message?.usage) {
		const usage = body.message.usage;
		return { tokens: usage.totalTokens, costUsd: usage.cost?.total };
	}

	const payload = body?.payload;
	if (payload?.result?.usage?.totalTokens !== undefined) {
		return { tokens: payload.result.usage.totalTokens };
	}
	const update = payload?.params?.update;
	if (update?.sessionUpdate === "usage_update" && update?.cost?.amount !== undefined) {
		return { costUsd: update.cost.amount };
	}

	return null;
}

// Returns a promise the caller must track and await before its step ends —
// `step.client()` is only valid while its step is executing, so a
// fire-and-forget call here can be torn down mid-flight the moment the step
// returns (observed empirically: telemetry rows silently never landed until
// this was awaited).
function recordUsage(
	client: any,
	trajectory: string,
	trace: Trace,
): Promise<void> | undefined {
	const usage = extractUsage(trace);
	if (!usage) return undefined;
	return client[telemetryActorName()]
		.getOrCreate(["telemetry", trajectory])
		.record({
			ts: trace.ts,
			star: trace.star,
			event: "usage",
			tokens: usage.tokens,
			costUsd: usage.costUsd,
		})
		.catch(() => {});
}

// Spawns this wave's stars, then durably (push, never polling) waits for a
// terminal trace (`done`/`finding`) per spawned star by subscribing to
// nebula's broadcast BEFORE spawning (the same subscribe-then-trigger
// ordering `src/cli/verbs/ask.ts` uses, to avoid missing an event that lands
// before the listener is live). Runs entirely inside one workflow step, so
// on replay (including across the gate-pause restart) a completed wave never
// re-spawns — the cached step output is returned as-is.
async function runWave(
	step: { client: () => any },
	trajectory: string,
	waveIndex: number,
	wave: WaveSpec,
	rivetEndpoint: string | undefined,
): Promise<WaveResult> {
	const client = step.client();
	const handle = client[nebulaActorName()].getOrCreate([trajectory]);
	const conn = handle.connect();

	const seen = new Map<string, Trace>();
	const pendingTelemetry: Promise<void>[] = [];
	let onUpdate: (() => void) | undefined;
	const stopWatch = conn.on("trace", (trace: Trace) => {
		const recorded = recordUsage(client, trajectory, trace);
		if (recorded) pendingTelemetry.push(recorded);
		if (trace.kind === "done" || trace.kind === "finding") {
			seen.set(trace.star, trace);
			onUpdate?.();
		}
	});
	await conn.ready;

	await emitTrace(client, trajectory, {
		star: "orchestrator",
		topic: trajectory,
		kind: "claim",
		body: JSON.stringify({ marker: "orchestrator:wave-start", wave: waveIndex, count: wave.stars.length }),
	});

	const starIds = await Promise.all(
		wave.stars.map((star) =>
			spawnStar({
				trajectory,
				agent: star.agent,
				prompt: star.prompt,
				cwd: star.cwd,
				rivetEndpoint,
			}),
		),
	);

	const results = await new Promise<Record<string, Trace>>((resolve) => {
		const check = () => {
			if (starIds.every((id) => seen.has(id))) {
				onUpdate = undefined;
				resolve(Object.fromEntries(starIds.map((id) => [id, seen.get(id)!])));
			}
		};
		onUpdate = check;
		check();
	});

	stopWatch();
	await Promise.allSettled(pendingTelemetry);
	await conn.dispose();

	await emitTrace(client, trajectory, {
		star: "orchestrator",
		topic: trajectory,
		kind: "finding",
		body: JSON.stringify({
			marker: "orchestrator:wave-done",
			wave: waveIndex,
			results: Object.fromEntries(Object.entries(results).map(([star, trace]) => [star, trace.kind])),
		}),
	});

	return { starIds, results };
}

export const orchestrator = actor({
	createState: (_c, input: OrchestratorInput): OrchestratorState => ({
		trajectory: input.trajectory,
		waves: input.waves,
		rivetEndpoint: input.rivetEndpoint,
		herdrPaneId: input.herdrPaneId,
		gates: {},
	}),

	events: {
		gateOpened: event<{ id: string; wave: number; question: string; ts: string; pane?: string }>(),
		// Mirrors gate.ts's "answered" event so the herdr doorbell bridge can
		// clear a pane's $q token the same way for either gate mechanism.
		gateAnswered: event<{
			id: string;
			wave: number;
			answer: string;
			answeredBy: string;
			ts: string;
			pane?: string;
		}>(),
	},

	actions: {
		// Shaped like gate.ts's `answer` action (same request/response shape,
		// same one-shot-queue-per-question design) — see the module comment.
		answer: async (
			c,
			{ gateId, answer, answeredBy }: { gateId: string; answer: string; answeredBy: string },
		): Promise<AnswerPayload> => {
			const gate = c.state.gates[gateId];
			if (!gate || !gate.open) {
				throw new Error(`orchestrator: no open gate ${gateId}`);
			}
			gate.open = false;
			const ts = new Date().toISOString();
			await c.queue.send(gateQueueName(gateId), { answer, answeredBy, ts });
			c.broadcast("gateAnswered", {
				id: gateId,
				wave: gate.wave,
				answer,
				answeredBy,
				ts,
				pane: gate.pane,
			});
			return { answer, answeredBy, ts };
		},

		openGates: (c): GateRecord[] => Object.values(c.state.gates).filter((g) => g.open),
	},

	run: workflow(async (ctx) => {
		const { trajectory, waves, rivetEndpoint } = await ctx.step(
			"read-config",
			async (step) => ({
				trajectory: step.state.trajectory,
				waves: step.state.waves,
				rivetEndpoint: step.state.rivetEndpoint,
			}),
		);

		await ctx.rollbackCheckpoint("plan");

		await ctx.step("plan-start", async (step) => {
			await emitTrace(step.client(), trajectory, {
				star: "orchestrator",
				topic: trajectory,
				kind: "claim",
				body: JSON.stringify({ marker: "orchestrator:plan-start", waves: waves.length }),
			});
		});

		for (let i = 0; i < waves.length; i++) {
			const wave = waves[i];

			await ctx.step({
				name: `wave-${i}`,
				timeout: 0,
				run: (step) => runWave(step, trajectory, i, wave, rivetEndpoint),
				rollback: async (_rollbackCtx, output: WaveResult) => {
					for (const starId of output.starIds) {
						const pid = getStarProcessId(starId);
						if (!pid) continue;
						try {
							process.kill(pid, "SIGKILL");
						} catch {
							// already dead
						}
					}
				},
			});

			const isLastWave = i === waves.length - 1;
			if (isLastWave) continue;

			const gateId = newGateId(trajectory, i);
			const question = `release wave ${i + 1}?`;

			await ctx.step(`open-gate-${i}`, async (step) => {
				const ts = new Date().toISOString();
				const pane = step.state.herdrPaneId;
				step.state.gates[gateId] = { id: gateId, wave: i, question, ts, open: true, pane };
				step.broadcast("gateOpened", { id: gateId, wave: i, question, ts, pane });
				await emitTrace(step.client(), trajectory, {
					star: "orchestrator",
					topic: trajectory,
					kind: "trace",
					body: JSON.stringify({ marker: "orchestrator:gate-open", gateId, wave: i, question }),
				});
			});

			// Native workflow queue suspension — durable across actor sleep/wake
			// and engine restart (the load-bearing pause; see ws-h-notes.md).
			const msg = await ctx.queue.next<AnswerPayload>(gateQueueName(gateId));

			await ctx.step(`close-gate-${i}`, async (step) => {
				await emitTrace(step.client(), trajectory, {
					star: "orchestrator",
					topic: trajectory,
					kind: "trace",
					body: JSON.stringify({ marker: "orchestrator:gate-answered", gateId, wave: i, answer: msg.body }),
				});
			});

			if (msg.body?.answer === "abort") {
				throw new RollbackError(`orchestrator: aborted at gate ${gateId} (wave ${i})`);
			}
		}

		await ctx.step("plan-done", async (step) => {
			await emitTrace(step.client(), trajectory, {
				star: "orchestrator",
				topic: trajectory,
				kind: "done",
				body: JSON.stringify({ marker: "orchestrator:plan-done", waves: waves.length }),
			});
		});
	}),
});
