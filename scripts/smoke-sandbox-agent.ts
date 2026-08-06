#!/usr/bin/env bun
// WS-D Task 1 (GATE): smoke test sandbox-agent@0.4.2 embedded mode against the
// two harnesses Cairn drives (claude, pi). Verdict decides whether WS-D's
// adapter drives each harness through sandbox-agent or falls back to a
// headless spawn (pre-authorized in the WS-D brief).
import { SandboxAgent } from "sandbox-agent";
import { local } from "sandbox-agent/local";

type Verdict = {
  harness: "claude" | "pi";
  status: "WORKS" | "FAILS";
  evidence: string;
};

const HARNESS_PORT: Record<"claude" | "pi", number> = { claude: 24681, pi: 24682 };
const ATTEMPT_TIMEOUT_MS = 20_000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`TIMEOUT after ${ms}ms: ${label}`)), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

async function killByPort(port: number): Promise<void> {
  // Belt-and-suspenders cleanup: the SDK's own dispose() SIGTERM/SIGKILLs its
  // spawned child directly, but a stuck ACP connection has been observed to
  // keep the process's health-check retry loop alive past dispose(). Killing
  // whatever is bound to our fixed port guarantees zero orphans regardless.
  const proc = Bun.spawn(["lsof", "-ti", `:${port}`], { stdout: "pipe", stderr: "pipe" });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  const pids = out.split("\n").map((s) => s.trim()).filter(Boolean);
  for (const pid of pids) {
    try {
      process.kill(Number(pid), "SIGKILL");
      console.log(`[cleanup] SIGKILL pid ${pid} (port ${port})`);
    } catch {
      // already dead
    }
  }
}

async function smokeHarness(harness: "claude" | "pi"): Promise<Verdict> {
  console.log(`\n=== smoke: ${harness} ===`);
  const port = HARNESS_PORT[harness];
  let sandbox: SandboxAgent | undefined;
  try {
    sandbox = await withTimeout(
      SandboxAgent.start({ sandbox: local({ port, log: "pipe" }) }),
      ATTEMPT_TIMEOUT_MS,
      `${harness}: SandboxAgent.start`,
    );

    const agentInfo = await withTimeout(sandbox.getAgent(harness), ATTEMPT_TIMEOUT_MS, `${harness}: getAgent`);
    console.log(`[${harness}] agent info: installed=${agentInfo.installed} credentialsAvailable=${agentInfo.credentialsAvailable}`);

    const session = await withTimeout(
      sandbox.createSession({ agent: harness, cwd: "/tmp" }),
      ATTEMPT_TIMEOUT_MS,
      `${harness}: createSession`,
    );
    console.log(`[${harness}] session created: id=${session.id}`);

    const events: string[] = [];
    const unsubscribe = session.onEvent((event) => {
      const line = `[${harness}] event sender=${event.sender} payload=${JSON.stringify(event.payload).slice(0, 300)}`;
      console.log(line);
      events.push(line);
    });

    const result = await withTimeout(
      session.prompt([{ type: "text", text: "print the word CAIRN and stop" }]),
      ATTEMPT_TIMEOUT_MS,
      `${harness}: session.prompt`,
    );
    unsubscribe();
    await sandbox.destroySession(session.id).catch(() => {});

    const evidence = `session=${session.id} promptResult=${JSON.stringify(result).slice(0, 500)} events=${events.length}`;
    console.log(`[${harness}] WORKS — ${evidence}`);
    return { harness, status: "WORKS", evidence };
  } catch (err) {
    const evidence = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    console.log(`[${harness}] FAILS — ${evidence}`);
    return { harness, status: "FAILS", evidence };
  } finally {
    if (sandbox) {
      await withTimeout(sandbox.dispose(), 5_000, `${harness}: dispose`).catch((disposeErr) => {
        console.log(`[${harness}] dispose warning (proceeding to port-kill cleanup): ${String(disposeErr)}`);
      });
    }
    await killByPort(port);
  }
}

const requested = process.argv.slice(2).filter((a): a is "claude" | "pi" => a === "claude" || a === "pi");
const harnesses = requested.length > 0 ? requested : (["claude", "pi"] as const);

const results: Verdict[] = [];
for (const harness of harnesses) {
  results.push(await smokeHarness(harness));
}

console.log("\n=== VERDICT TABLE ===");
console.log("harness  | status | evidence");
for (const r of results) {
  console.log(`${r.harness.padEnd(8)} | ${r.status.padEnd(6)} | ${r.evidence.slice(0, 200)}`);
}

if (results.every((r) => r.status === "FAILS")) {
  console.error("\nBOTH HARNESSES FAILED — this is a double failure per the WS-D brief. STOP and escalate via ask_user.");
  process.exit(1);
}

process.exit(0);
