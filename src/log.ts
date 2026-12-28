// One JSON object per line on stdout. Never pass a token, a secret or a message's text.
function print(level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) {
  console[level](JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields }));
}

function describe(error: unknown): unknown {
  return error instanceof Error ? (error.stack ?? error.message) : error;
}

export const log = {
  info: (msg: string, fields: Record<string, unknown> = {}) => print("info", msg, fields),
  warn: (msg: string, fields: Record<string, unknown> = {}) => print("warn", msg, fields),
  error: (msg: string, error: unknown, fields: Record<string, unknown> = {}) =>
    print("error", msg, { ...fields, error: describe(error) }),
};
