// Puts the numbers in .env on the Cloud API: once per number, typed by its owner, because
// the PIN is theirs. `npm run register`, or see INSTALL.md for the Docker form.
import { createInterface } from "node:readline/promises";

import { config } from "./config.ts";
import { graph } from "./graph.ts";

const terminal = createInterface({ input: process.stdin, output: process.stdout });
for (const id of config.meta.phoneNumberIds) {
  const pin = await terminal.question(
    `6-digit PIN for phone number ID ${id} (its two-step verification PIN, or a new one to set): `,
  );
  if (!/^\d{6}$/.test(pin.trim())) {
    console.error("The PIN is 6 digits. Nothing was sent.");
    process.exitCode = 1;
    break;
  }
  try {
    await graph.register(id, pin.trim());
    console.log(`Registered ${id}. Keep the PIN: Meta asks for it again.`);
  } catch (error) {
    console.error(`Not registered: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
terminal.close();
