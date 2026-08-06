/**
 * Trace schema shared by every Cairn workstream (frozen; changes need
 * coordinator sign-off — see .madewell/work/packages/_shared-contract.md).
 */
export type TraceKind = "trace" | "claim" | "finding" | "done";

export const TRACE_KINDS: readonly TraceKind[] = [
	"trace",
	"claim",
	"finding",
	"done",
] as const;

export type Trace = {
	id: string; // unique
	ts: string; // ISO8601
	star: string; // who emitted
	topic: string; // trail key
	kind: TraceKind;
	body: string; // <10KB; large artifacts go to files under artifacts/ with the trace carrying the path
	weight: number; // decays on an alarm; below-floor traces move to compost (retained, queryable)
};

export type NewTraceInput = {
	star: string;
	topic: string;
	kind: TraceKind;
	body: string;
	weight?: number;
	id?: string;
	ts?: string;
};

export function newTrace(input: NewTraceInput): Trace {
	return {
		id: input.id ?? crypto.randomUUID(),
		ts: input.ts ?? new Date().toISOString(),
		star: input.star,
		topic: input.topic,
		kind: input.kind,
		body: input.body,
		weight: input.weight ?? 1,
	};
}
