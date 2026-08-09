/**
 * Google OAuth — read-only, loopback flow, cached tokens.
 *
 * Read-only by construction (REQ-ING-01): the scope list lives in config and
 * nothing in this codebase calls a mutating Google endpoint.
 *
 * Run directly to authorize: `bun run auth`
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname } from 'node:path';
import { google } from 'googleapis';
import type { OAuth2Client } from 'google-auth-library';
import { config } from './config';

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

function credentialsFromEnv(): { clientId: string; clientSecret: string } {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new AuthError(
      'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are required.\n' +
        '  1. https://console.cloud.google.com/apis/credentials\n' +
        '  2. Create an OAuth 2.0 Client ID, application type "Desktop app"\n' +
        '  3. Enable the Gmail API and the Google Drive API for the project\n' +
        '  4. Add yourself as a test user on the OAuth consent screen\n' +
        '  5. Copy both values into .env (see .env.example)',
    );
  }
  return { clientId, clientSecret };
}

function newClient(): OAuth2Client {
  const { clientId, clientSecret } = credentialsFromEnv();
  return new google.auth.OAuth2(
    clientId,
    clientSecret,
    `http://127.0.0.1:${config.google.oauthPort}/oauth2callback`,
  );
}

async function loadTokens(): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await readFile(config.paths.googleTokens, 'utf8'));
  } catch {
    return null;
  }
}

async function saveTokens(tokens: Record<string, unknown>): Promise<void> {
  await mkdir(dirname(config.paths.googleTokens), { recursive: true });
  await writeFile(config.paths.googleTokens, JSON.stringify(tokens, null, 2), {
    encoding: 'utf8',
    mode: 0o600, // tokens are credentials; keep them off the group/other bits
  });
}

/**
 * One-time interactive consent over a loopback redirect.
 *
 * A local HTTP listener is used rather than the out-of-band copy-paste flow
 * because Google deprecated OOB, and it keeps the authorization code out of
 * the terminal scrollback.
 */
async function authorizeInteractive(client: OAuth2Client): Promise<void> {
  const url = client.generateAuthUrl({
    access_type: 'offline', // required to receive a refresh token
    prompt: 'consent', // force a refresh token even on re-authorization
    scope: [...config.google.scopes],
  });

  const code = await new Promise<string>((resolve, reject) => {
    const server = createServer((req, res) => {
      const parsed = new URL(req.url ?? '/', `http://127.0.0.1:${config.google.oauthPort}`);
      if (parsed.pathname !== '/oauth2callback') {
        res.writeHead(404).end();
        return;
      }

      const error = parsed.searchParams.get('error');
      const received = parsed.searchParams.get('code');

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        error
          ? `<h1>Authorization failed</h1><p>${error}</p><p>You can close this tab.</p>`
          : '<h1>Authorized</h1><p>You can close this tab and return to the terminal.</p>',
      );

      server.close();
      if (error) reject(new AuthError(`Google returned: ${error}`));
      else if (!received) reject(new AuthError('no authorization code in callback'));
      else resolve(received);
    });

    server.on('error', (err) =>
      reject(new AuthError(`could not bind port ${config.google.oauthPort}: ${err.message}`)),
    );

    server.listen(config.google.oauthPort, '127.0.0.1', () => {
      console.log('\nOpen this URL to authorize (read-only Gmail + Drive):\n');
      console.log(`  ${url}\n`);
      console.log(`Waiting for the callback on 127.0.0.1:${config.google.oauthPort} …`);
    });

    setTimeout(() => {
      server.close();
      reject(new AuthError('timed out after 5 minutes waiting for authorization'));
    }, 5 * 60_000).unref();
  });

  const { tokens } = await client.getToken(code);
  if (!tokens.refresh_token) {
    throw new AuthError(
      'Google did not return a refresh token. Revoke the app at ' +
        'https://myaccount.google.com/permissions and run `bun run auth` again.',
    );
  }
  client.setCredentials(tokens);
  await saveTokens(tokens as Record<string, unknown>);
  console.log(`\nTokens saved to ${config.paths.googleTokens}`);
}

/**
 * An authorized client, reusing cached tokens when possible (REQ-ING-02).
 * The googleapis client refreshes access tokens on its own; the `tokens`
 * listener persists the rotated values so the next process start is silent.
 */
export async function getAuthorizedClient(opts: { interactive?: boolean } = {}): Promise<OAuth2Client> {
  const client = newClient();
  const cached = await loadTokens();

  if (cached) {
    client.setCredentials(cached);
    client.on('tokens', (fresh) => {
      void saveTokens({ ...cached, ...fresh });
    });
    return client;
  }

  if (opts.interactive === false) {
    throw new AuthError('Not authorized yet. Run `bun run auth` first.');
  }

  await authorizeInteractive(client);
  return client;
}

export async function isAuthorized(): Promise<boolean> {
  return (await loadTokens()) !== null;
}

if (import.meta.main) {
  try {
    const client = await getAuthorizedClient({ interactive: true });
    // Verify with a Gmail-scoped call. `oauth2.userinfo` would need the
    // userinfo.email scope, which we deliberately do not request.
    const profile = await google.gmail({ version: 'v1', auth: client }).users.getProfile({
      userId: 'me',
    });
    console.log(`\nAuthorized as ${profile.data.emailAddress}`);
    console.log('Scopes granted are read-only. Next: `bun run ingest`');
  } catch (err) {
    console.error(`\n${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
