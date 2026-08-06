import { actor, event } from "rivetkit";

// Mirrors the shared-contract Trace type (src/schema.ts, owned by WS-B). Kept
// local per the WS-C brief until the coordinator unifies imports at merge.
export type Trace = {
	id: string;
	ts: string;
	star: string;
	topic: string;
	kind: "trace" | "claim" | "finding" | "done";
	body: string;
	weight: number;
};

export type AskOptions = {
	pane?: string;
};

export type QuestionMessage = {
	id: string;
	star: string;
	topic: string;
	question: string;
	options?: AskOptions;
	ts: string;
};

export type AnswerPayload = {
	answer: string;
	answeredBy: string;
	ts: string;
};

export type OpenQuestion = {
	id: string;
	star: string;
	topic: string;
	question: string;
	options?: AskOptions;
	ts: string;
};

type GateState = {
	open: Record<string, OpenQuestion>;
	traces: Trace[];
};

function newTraceId(): string {
	return crypto.randomUUID();
}

// Question ids are namespaced `<trajectory>::<uuid>` using the actor's own
// key (never a caller-supplied trajectory) so `cairn answer <questionId> ...`
// can recover which gate actor to address without a separate --trajectory
// flag, matching the brief's exact CLI signature.
function newQuestionId(trajectory: string): string {
	return `${trajectory}::${crypto.randomUUID()}`;
}

export function trajectoryOfQuestionId(questionId: string): string {
	const i = questionId.indexOf("::");
	if (i === -1) {
		throw new Error(`gate: malformed question id ${questionId}`);
	}
	return questionId.slice(0, i);
}

// Each question gets its own single-use queue channel, `q:<questionId>`,
// rather than all questions sharing one named queue. This is not
// stylistic: the engine's completable-queue checkout is a strict one-at-
// a-time lease (`next`/`iter` REFUSE to advance to another message until
// `.complete()` has been called on the one currently checked out — verified
// empirically this session; a single shared consumer loop crashes the
// actor's `run` handler the instant a second question arrives while the
// first is still open). A dedicated per-question channel is sent to,
// dequeued from, and completed exactly once each, by different actions, so
// no two questions ever contend for the same checkout and any number can be
// open concurrently. Deliberately NOT declared in a static `queues:` schema
// config (that config's keys constrain `QueueFilterName` to a fixed literal
// set) — omitting it lets `c.queue` accept any dynamic string name.
function queueNameFor(questionId: string): string {
	return `q:${questionId}`;
}

export const gate = actor({
	createState: (): GateState => ({
		open: {},
		traces: [],
	}),

	events: {
		// Push-shaped signal for the Herdr doorbell bridge (src/herdr/doorbell.ts)
		// and any other external listener — a persisted `connect()` + `.on()`
		// subscription, never a poll loop.
		opened: event<QuestionMessage>(),
		answered: event<{
			id: string;
			star: string;
			topic: string;
			pane?: string;
			answer: string;
			answeredBy: string;
			ts: string;
		}>(),
	},

	actions: {
		ask: async (
			c,
			{
				star,
				topic,
				question,
				options,
			}: { star: string; topic: string; question: string; options?: AskOptions },
		): Promise<AnswerPayload> => {
			const id = newQuestionId(String(c.key[c.key.length - 1] ?? ""));
			const ts = new Date().toISOString();

			c.state.open[id] = { id, star, topic, question, options, ts };
			c.state.traces.push({
				id: newTraceId(),
				ts,
				star,
				topic,
				kind: "trace",
				body: JSON.stringify({ marker: "nq:question", id, question, options }),
				weight: 1,
			});
			c.broadcast("opened", { id, star, topic, question, options, ts });

			// Suspends here — no timeout, no polling — until `answer` dequeues
			// and completes this exact message on its dedicated channel.
			const result = await c.queue.enqueueAndWait(queueNameFor(id), {
				id,
				star,
				topic,
				question,
				options,
				ts,
			});
			return result as AnswerPayload;
		},

		answer: async (
			c,
			{
				questionId,
				answer,
				answeredBy,
			}: { questionId: string; answer: string; answeredBy: string },
		): Promise<AnswerPayload> => {
			const open = c.state.open[questionId];
			if (!open) {
				throw new Error(`gate: no open question ${questionId}`);
			}

			// One-shot dequeue-then-complete on this question's own channel —
			// never shared with any other question, so this cannot collide with
			// the single-outstanding-checkout constraint described above.
			const msg = await c.queue.next({
				names: [queueNameFor(questionId)],
				completable: true,
			});

			const ts = new Date().toISOString();
			const payload: AnswerPayload = { answer, answeredBy, ts };

			await msg.complete(payload);
			delete c.state.open[questionId];

			c.state.traces.push({
				id: newTraceId(),
				ts,
				star: answeredBy,
				topic: open.topic,
				kind: "trace",
				body: JSON.stringify({
					marker: "nq:answer",
					questionId,
					answer,
					answeredBy,
				}),
				weight: 1,
			});
			c.broadcast("answered", {
				id: questionId,
				star: open.star,
				topic: open.topic,
				pane: open.options?.pane,
				answer,
				answeredBy,
				ts,
			});

			return payload;
		},

		open: (c): OpenQuestion[] => Object.values(c.state.open),
	},
});
