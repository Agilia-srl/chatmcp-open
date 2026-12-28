// The whole configuration, from the environment. The process doesn't start on a bad one.
type Env = Record<string, string | undefined>;

const MIN_SECRET_LENGTH = 32;

const REQUIRED = [
  "DATABASE_URL",
  "PUBLIC_URL",
  "MCP_TOKEN",
  "META_APP_SECRET",
  "META_VERIFY_TOKEN",
  "META_ACCESS_TOKEN",
  "META_WABA_ID",
  "META_PHONE_NUMBER_IDS",
];

const idsIn = (value: string | undefined) =>
  (value ?? "").split(",").flatMap((id) => id.trim() || []);

/** What keeps the server from starting; empty when nothing does. Names variables, never values. */
export function problemsIn(env: Env): string[] {
  const problems = REQUIRED.filter((name) => !env[name]?.trim()).map((name) => `${name} is missing`);
  for (const name of ["MCP_TOKEN", "MCP_URL_SECRET"]) {
    const length = env[name]?.trim().length ?? 0;
    if (length > 0 && length < MIN_SECRET_LENGTH) {
      problems.push(
        `${name} must be at least ${MIN_SECRET_LENGTH} characters: use "openssl rand -hex 32"`,
      );
    }
  }
  if (env.MCP_URL_SECRET?.trim() && env.MCP_URL_SECRET.trim() === env.MCP_TOKEN?.trim()) {
    problems.push("MCP_URL_SECRET must differ from MCP_TOKEN");
  }
  if (env.PUBLIC_URL?.trim() && !URL.canParse(env.PUBLIC_URL.trim())) {
    problems.push("PUBLIC_URL must be a full address, like https://whatsapp.example.com");
  }
  for (const id of [...idsIn(env.META_WABA_ID), ...idsIn(env.META_PHONE_NUMBER_IDS)]) {
    if (!/^\d+$/.test(id)) {
      problems.push(
        "META_WABA_ID and META_PHONE_NUMBER_IDS are Meta's ids, digits only, not phone numbers",
      );
      break;
    }
  }
  return problems;
}

function load(env: Env) {
  const problems = problemsIn(env);
  if (problems.length > 0) {
    console.error(`chatmcp can't start. Fix these in .env:\n- ${problems.join("\n- ")}`);
    process.exit(1);
  }
  const get = (name: string) => (env[name] ?? "").trim();
  return {
    databaseUrl: get("DATABASE_URL"),
    publicUrl: new URL(get("PUBLIC_URL")).origin,
    port: Number(get("PORT") || 3000),
    dataDir: get("DATA_DIR") || "data",
    mcpToken: get("MCP_TOKEN"),
    /** Opens /mcp/<secret>, for clients that can't send a header. Empty: no such address. */
    mcpUrlSecret: get("MCP_URL_SECRET"),
    meta: {
      appSecret: get("META_APP_SECRET"),
      verifyToken: get("META_VERIFY_TOKEN"),
      accessToken: get("META_ACCESS_TOKEN"),
      wabaId: get("META_WABA_ID"),
      phoneNumberIds: idsIn(env.META_PHONE_NUMBER_IDS),
      graphVersion: get("META_GRAPH_VERSION") || "v24.0",
    },
  };
}

export const config = load(process.env);
