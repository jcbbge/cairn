// cairn ui's own narrow config reader. WS-M's src/config.ts (loadConfig)
// only surfaces `trajectory` and `agents` -- the two fields cairn init
// actually writes. Rather than expand that file's public shape mid-flight
// for one extra section, this reads the `[ui]` table itself with the same
// tiny hand-rolled parser style, and reuses loadConfig/findConfigPath
// read-only for the project's trajectory (a good seed when the trajectory
// index actor is unreachable).
import { readFileSync } from "node:fs";
import { findConfigPath, loadConfig } from "../config";

export type UiConfig = {
	embeddingsUrl?: string;
	embeddingsModel?: string;
	seedTrajectory?: string;
};

function readUiSection(configPath: string): Record<string, string> {
	const text = readFileSync(configPath, "utf8");
	const out: Record<string, string> = {};
	let inUi = false;
	for (const rawLine of text.split("\n")) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const section = line.match(/^\[([^\]]+)\]$/);
		if (section) {
			inUi = section[1].trim() === "ui";
			continue;
		}
		if (!inUi) continue;
		const kv = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
		if (!kv) continue;
		let value = kv[2].trim();
		if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
		out[kv[1].trim()] = value;
	}
	return out;
}

export function loadUiConfig(startDir: string = process.cwd()): UiConfig {
	const seedTrajectory = loadConfig(startDir)?.trajectory;
	const configPath = findConfigPath(startDir);
	if (!configPath) return { seedTrajectory };
	try {
		const ui = readUiSection(configPath);
		return {
			embeddingsUrl: ui.embeddings_url || undefined,
			embeddingsModel: ui.embeddings_model || undefined,
			seedTrajectory,
		};
	} catch {
		return { seedTrajectory };
	}
}
