// Imported first by the tests: a configuration of their own, and their own database.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const database = process.env.TEST_DATABASE_URL ?? "postgres://postgres@localhost:5432/chatmcp_test";
// The tests empty it.
if (!new URL(database).pathname.endsWith("_test")) {
  throw new Error("TEST_DATABASE_URL must name a database that ends in _test");
}

export const env = {
  DATABASE_URL: database,
  PUBLIC_URL: "http://localhost:3199",
  PORT: "3199",
  DATA_DIR: mkdtempSync(path.join(tmpdir(), "chatmcp-test-")),
  MCP_TOKEN: "test-token-".padEnd(48, "x"),
  MCP_URL_SECRET: "test-path-".padEnd(48, "y"),
  META_APP_SECRET: "test-app-secret",
  META_VERIFY_TOKEN: "test-verify-token",
  META_ACCESS_TOKEN: "test-access-token",
  META_WABA_ID: "200000000000001",
  META_PHONE_NUMBER_IDS: "100000000000001",
};
Object.assign(process.env, env);
