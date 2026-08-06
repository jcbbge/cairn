// Pane-token surface for the gate's nQ doorbell (task 3 of the WS-C brief).
//
// Mirrors the pattern documented in ~/herdr-spine/docs/spine-tokens.md and
// implemented for Tower's own ask flow in ~/.tower/hooks/ask-bridge.mjs:
// `herdr pane report-metadata` writes a TTL-expiring token to a pane;
// `pane list` / `api snapshot` read tokens back (`pane.get` does not).
//
// We reuse the existing `$q` token (not a new `cairn:`-namespaced token)
// because it already has a consumer: the L3 spine daemon watches `$q` on
// blocked panes to decide when to escalate. Source is tagged `custom:cairn`
// (distinct from Tower's own `custom:spine` writes) so origins stay
// distinguishable on a pane that both systems touch.

const SOURCE = "custom:cairn";
const Q_TTL_MS = 3_600_000; // 1h — matches spine-tokens.md's $q convention
const Q_MAX = 200;

function shorten(s: string, max = Q_MAX): string {
	const t = s.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
	if (t.length <= max) return t;
	const cut = t.slice(0, max - 4);
	const sp = cut.lastIndexOf(" ");
	return (sp > cut.length * 0.6 ? cut.slice(0, sp) : cut) + " ...";
}

export type TokenResult =
	| { ok: true }
	| { ok: false; command: string; error: string };

async function runHerdr(args: string[]): Promise<TokenResult> {
	const command = ["herdr", ...args].join(" ");
	try {
		const proc = Bun.spawn(["herdr", ...args], {
			stdout: "pipe",
			stderr: "pipe",
		});
		const [code, stderr] = await Promise.all([
			proc.exited,
			new Response(proc.stderr).text(),
		]);
		if (code !== 0) {
			return { ok: false, command, error: stderr.trim() || `exit ${code}` };
		}
		return { ok: true };
	} catch (err) {
		return {
			ok: false,
			command,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

export function setQuestionToken(pane: string, question: string): Promise<TokenResult> {
	return runHerdr([
		"pane",
		"report-metadata",
		pane,
		"--source",
		SOURCE,
		"--token",
		`q=${shorten(question)}`,
		"--ttl-ms",
		String(Q_TTL_MS),
	]);
}

export function clearQuestionToken(pane: string): Promise<TokenResult> {
	return runHerdr([
		"pane",
		"report-metadata",
		pane,
		"--source",
		SOURCE,
		"--clear-token",
		"q",
	]);
}
