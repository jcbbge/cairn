import { createClient } from "rivetkit/client";

const client = createClient(process.env.RIVET_ENDPOINT ?? "http://localhost:6420");
const counter = client.hello.getOrCreate(["restart-proof"]);

const action = process.argv[2];
if (action === "increment") {
	console.log(await counter.increment());
} else if (action === "get") {
	console.log(await counter.get());
} else {
	throw new Error(`unknown action: ${action}`);
}
