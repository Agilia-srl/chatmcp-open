// An agent: a real MCP client over HTTP.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

export async function connectAgent(url: string, token?: string) {
  const client = new Client({ name: "test-agent", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: token ? { headers: { authorization: `Bearer ${token}` } } : {},
    }),
  );
  return {
    client,
    /** Calls a tool; answers its text and whether it was a refusal. */
    async call(name: string, args: Record<string, unknown> = {}) {
      const result = await client.callTool({ name, arguments: args });
      const [first] = result.content;
      return { text: first?.type === "text" ? first.text : "", refused: result.isError === true };
    },
  };
}

export async function until<T>(what: string, look: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const found = await look();
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
}
