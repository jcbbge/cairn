// WS-M cairn.toml loader. Deliberately a small hand-rolled reader, not a
// general TOML parser -- cairn.toml's own generated shape (src/cli/verbs/
// init.ts's TEMPLATE) is flat: top-level string keys plus one [agents]
// table of string values. Anything beyond that shape (arrays, nested
// tables, multi-line strings) is out of scope; this file only needs to
// read back what `cairn init` writes.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type AgentsConfig = {
	default?: string;
	[role: string]: string | undefined;
};

export type CairnConfig = {
	trajectory: string;
	agents: AgentsConfig;
	configPath: string;
};

function parseToml(text: string): Record<string, any> {
	const root: Record<string, any> = {};
	let section: Record<string, any> = root;
	for (const rawLine of text.split("\n")) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const sectionMatch = line.match(/^\[([^\]]+)\]$/);
		if (sectionMatch) {
			const name = sectionMatch[1].trim();
			root[name] = root[name] ?? {};
			section = root[name];
			continue;
		}
		const kv = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
		if (!kv) continue;
		const key = kv[1].trim();
		let value: any = kv[2].trim();
		if (value.startsWith('"') && value.endsWith('"')) {
			value = value.slice(1, -1);
		} else if (value === "true") {
			value = true;
		} else if (value === "false") {
			value = false;
		} else if (value !== "" && !Number.isNaN(Number(value))) {
			value = Number(value);
		}
		section[key] = value;
	}
	return root;
}

export function findConfigPath(startDir: string): string | undefined {
	let dir = startDir;
	for (;;) {
		const candidate = join(dir, "cairn.toml");
		if (existsSync(candidate)) return candidate;
		const parent = dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
}

export function loadConfig(startDir: string = process.cwd()): CairnConfig | undefined {
	const configPath = findConfigPath(startDir);
	if (!configPath) return undefined;
	let parsed: Record<string, any>;
	try {
		parsed = parseToml(readFileSync(configPath, "utf8"));
	} catch {
		return undefined;
	}
	const trajectory = parsed.trajectory;
	if (!trajectory) return undefined;
	return {
		trajectory: String(trajectory),
		agents: parsed.agents ?? {},
		configPath,
	};
}

// Shared by CLI verbs that take a trajectory positional: returns the
// explicit value if given, else the nearest cairn.toml's trajectory
// (walking up from cwd), else undefined -- each verb keeps its own usage
// message, so resolution failure is left to the caller to report.
export function resolveTrajectory(explicit: string | undefined): string | undefined {
	if (explicit) return explicit;
	return loadConfig()?.trajectory;
}

// spawnStar's config-read seam (src/adapter/star.ts imports only this):
// role-specific [agents] entry first, falling back to [agents].default,
// falling back to undefined (the caller keeps its own hardcoded default in
// that case -- this never throws, so a project with no cairn.toml at all
// behaves exactly as it did before this file existed).
export function resolveAgentDefault(role: string = "default"): string | undefined {
	const config = loadConfig();
	if (!config) return undefined;
	return config.agents[role] ?? config.agents.default;
}
