// Shared actor-type declaration for the whole test suite (tests/**).
//
// Fixes the cross-registry actor-wake routing trap WS-H documented in
// DECISIONS.md, now manifesting at CI-exact suite scale (`bun test`, no
// path filter, every file in one process against one shared engine): each
// test file spins its own dev registry/runner connection, and when several
// are live at once, the engine can route a wake for a given actor TYPE to
// WHICHEVER connected runner it picks -- including one that legitimately
// never declared some OTHER type a trajectory also touches, because that
// runner's own file never needed it. The result is exactly
// `not_registered: Actor factory <type> is not registered` for a runner
// that was never wrong on its own -- only incomplete relative to the full
// union of types now simultaneously live on the shared engine.
//
// Fix: every test file still gets its OWN registry/runner connection (own
// beforeAll/afterAll lifecycle, unchanged, so each connection stays
// short-lived and scoped to that file's own tests -- deliberately NOT one
// giant shared connection for the whole suite's runtime, which was tried
// first and introduced its own flakiness under sustained load: e.g. a real
// read returning an empty result immediately after a real emit, that never
// happens on a fresh, lightly-loaded connection). Only the SET of actor
// types each registry declares changes: every one now declares the full
// union any test file touches, so no matter which connected runner the
// engine picks for a given wake, it's never missing a type.
import { setup } from "rivetkit";
import { nebula } from "../src/actors/nebula";
import { gate } from "../src/actors/gate";
import { orchestrator } from "../src/actors/orchestrator";
import { telemetry } from "../src/actors/telemetry";
import { trajectoryIndex } from "../src/actors/index";
import { nebula_dev_d } from "../src/adapter/dev-nebula";

export function createDevRegistry() {
	return setup({ use: { nebula, gate, orchestrator, telemetry, index: trajectoryIndex, nebula_dev_d } });
}

export type DevRegistry = ReturnType<typeof createDevRegistry>;
