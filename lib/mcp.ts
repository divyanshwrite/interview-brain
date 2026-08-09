/**
 * gbrain HTTP MCP client — the READ path.
 *
 * Why HTTP rather than shelling out to the CLI (REQ-OPS-02): `GBRAIN_MCP_URL`
 * becomes the only binding between the app and the brain, so hosting the UI
 * elsewhere is a config change. A CLI shell-out would work locally and be
 * unshippable.
 *
 * Why this is safe: the client registers for `read` scope only, and gbrain
 * enforces that server-side. A write op over this transport comes back
 * `insufficient_scope` — verified, not assumed. The read-only guarantee does
 * not depend on us remembering to only call read tools.
 *
 * Spec: 03-agent-contract.md §Transport
 */

const MCP_URL = (process.env.GBRAIN_MCP_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '');

export class McpError extends Error {
  constructor(
    message: string,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = 'McpError';
  }
}

interface RegisteredClient {
  client_id: string;
  client_secret: string;
}

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

// Process-lifetime caches. Next dev-mode module reloads reset these, which
// costs one extra registration round-trip and is otherwise harmless.
let clientPromise: Promise<RegisteredClient> | null = null;
let tokenCache: CachedToken | null = null;

/**
 * Dynamic Client Registration.
 *
 * `redirect_uris` is required by the server's metadata validation even for a
 * client_credentials client that will never use a redirect.
 */
async function registerClient(): Promise<RegisteredClient> {
  const preId = process.env.GBRAIN_CLIENT_ID;
  const preSecret = process.env.GBRAIN_CLIENT_SECRET;
  if (preId && preSecret) return { client_id: preId, client_secret: preSecret };

  const res = await fetch(`${MCP_URL}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'personal-brain',
      redirect_uris: ['http://127.0.0.1:3000/callback'],
      grant_types: ['client_credentials'],
      token_endpoint_auth_method: 'client_secret_post',
      scope: 'read',
    }),
  });

  if (!res.ok) {
    throw new McpError(
      `client registration failed (${res.status}). Is gbrain running with ` +
        `--enable-dcr-insecure?\n  gbrain serve --http --port 8787 --enable-dcr-insecure`,
      await res.text().catch(() => undefined),
    );
  }

  const body = (await res.json()) as RegisteredClient;
  if (!body.client_id || !body.client_secret) {
    throw new McpError('registration response missing client credentials', body);
  }
  return body;
}

async function getToken(): Promise<string> {
  // 60s skew guard so a token does not expire mid-request.
  if (tokenCache && tokenCache.expiresAt > Date.now() + 60_000) return tokenCache.accessToken;

  clientPromise ??= registerClient();
  const client = await clientPromise;

  const res = await fetch(`${MCP_URL}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: client.client_id,
      client_secret: client.client_secret,
      scope: 'read',
    }),
  });

  if (!res.ok) {
    // A stale cached registration (server restarted, DB reset) shows up here.
    // Drop it so the next call re-registers rather than failing forever.
    clientPromise = null;
    throw new McpError(`token request failed (${res.status})`, await res.text().catch(() => undefined));
  }

  const body = (await res.json()) as { access_token: string; expires_in: number };
  tokenCache = {
    accessToken: body.access_token,
    expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
  };
  return tokenCache.accessToken;
}

/**
 * gbrain answers /mcp with an SSE frame even for a single response, so the
 * body is `event: message\ndata: {...}` rather than bare JSON.
 */
function parseSseJson(raw: string): unknown {
  const dataLines = raw
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).trim());

  if (dataLines.length === 0) {
    try {
      return JSON.parse(raw); // plain JSON, in case framing changes
    } catch {
      throw new McpError('could not parse MCP response', raw.slice(0, 500));
    }
  }

  try {
    return JSON.parse(dataLines.join(''));
  } catch {
    throw new McpError('could not parse MCP data frame', dataLines.join('').slice(0, 500));
  }
}

let requestId = 0;

async function rpc(method: string, params?: Record<string, unknown>): Promise<unknown> {
  const token = await getToken();

  const res = await fetch(`${MCP_URL}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++requestId, method, params }),
  });

  if (res.status === 401) {
    tokenCache = null; // expired or revoked; caller may retry
    throw new McpError('MCP rejected the bearer token (401)');
  }
  if (!res.ok) {
    throw new McpError(`MCP ${method} failed (${res.status})`, await res.text().catch(() => undefined));
  }

  const parsed = parseSseJson(await res.text()) as {
    result?: unknown;
    error?: { message?: string };
  };
  if (parsed.error) throw new McpError(parsed.error.message ?? 'MCP returned an error', parsed.error);
  return parsed.result;
}

export interface ToolCallResult {
  /** Text payload, already unwrapped from the MCP content envelope. */
  text: string;
  /** True when gbrain flagged the call as failed (e.g. insufficient_scope). */
  isError: boolean;
}

/**
 * Invoke a gbrain operation.
 *
 * Errors are RETURNED rather than thrown: a tool failure should go back to the
 * model as a tool result so it can adapt (03-agent-contract.md §Failure
 * behaviour). Throwing would abort the turn over a recoverable problem.
 */
export async function callTool(
  name: string,
  args: Record<string, unknown>,
): Promise<ToolCallResult> {
  try {
    const result = (await rpc('tools/call', { name, arguments: args })) as {
      content?: Array<{ type: string; text?: string }>;
      isError?: boolean;
    };

    const text = (result.content ?? [])
      .filter((c) => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text as string)
      .join('\n');

    return { text: text || '(empty result)', isError: result.isError === true };
  } catch (err) {
    return {
      text: `Tool error: ${err instanceof Error ? err.message : String(err)}`,
      isError: true,
    };
  }
}

/** Names of the operations gbrain exposes. Used to validate the tool surface. */
export async function listToolNames(): Promise<string[]> {
  const result = (await rpc('tools/list')) as { tools?: Array<{ name: string }> };
  return (result.tools ?? []).map((t) => t.name);
}

export async function health(): Promise<{ ok: boolean; detail: string }> {
  try {
    const res = await fetch(`${MCP_URL}/health`);
    if (!res.ok) return { ok: false, detail: `health returned ${res.status}` };
    const body = (await res.json()) as { status?: string; version?: string; engine?: string };
    return {
      ok: body.status === 'ok',
      detail: `gbrain ${body.version ?? '?'} (${body.engine ?? '?'}) at ${MCP_URL}`,
    };
  } catch (err) {
    return {
      ok: false,
      detail:
        `cannot reach gbrain at ${MCP_URL}. Start it with:\n` +
        `  gbrain serve --http --port 8787 --enable-dcr-insecure\n` +
        `  (${err instanceof Error ? err.message : String(err)})`,
    };
  }
}

export const mcpUrl = MCP_URL;
