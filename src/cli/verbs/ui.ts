#!/usr/bin/env bun
// cairn ui [--port N] [--no-open]
//
// Starts the live substrate visualizer: a browser tab meant to stay open
// all day next to an editor, not a terminal dashboard. Binds localhost
// only. Directly executable (this file's own `if (import.meta.main)`
// guard), independent of src/cli/index.ts's verb table -- see
// .madewell/work/reports/ws-o-notes.md for the coordinator's one-line
// wiring snippet.
import { startServer } from "../../ui/server";

const DEFAULT_PORT = 6425;

function parseFlags(args: string[]): { port: number; open: boolean } {
	let port = DEFAULT_PORT;
	let open = true;
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (a === "--port") {
			port = Number(args[++i]) || DEFAULT_PORT;
		} else if (a === "--no-open") {
			open = false;
		}
	}
	return { port, open };
}

function openBrowser(url: string): void {
	const cmd =
		process.platform === "darwin"
			? ["open", url]
			: process.platform === "win32"
				? ["cmd", "/c", "start", "", url]
				: ["xdg-open", url];
	try {
		Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore" });
	} catch {
		console.error(`cairn ui: could not auto-open a browser; visit ${url} manually`);
	}
}

const verb = {
	name: "ui",
	description: "ui [--port N] [--no-open] — live substrate visualizer in a browser tab",
	run: async (args: string[]): Promise<number> => {
		const { port, open } = parseFlags(args);
		const handle = await startServer({ port });
		console.error(`cairn ui: listening on ${handle.url}`);

		if (open) openBrowser(handle.url);

		return await new Promise<number>((resolve) => {
			let stopping = false;
			const shutdown = (code: number) => {
				if (stopping) return;
				stopping = true;
				void handle.stop().then(() => resolve(code));
			};
			process.on("SIGINT", () => shutdown(0));
			process.on("SIGTERM", () => shutdown(0));
		});
	},
};

export default verb;
if (import.meta.main) process.exit(await verb.run(Bun.argv.slice(2)));
