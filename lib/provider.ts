/**
 * Model provider resolution.
 *
 * The agent talks the Anthropic Messages API. That can be served by Anthropic
 * directly, or by OpenRouter's "Anthropic Skin" — a compatibility endpoint at
 * https://openrouter.ai/api that accepts and returns Anthropic's exact wire
 * format, passing thinking blocks, native tool use and streaming through
 * untouched. Either way the SDK and the agent loop are the same code; only the
 * base URL, key and model slug change.
 *
 * Capability flags exist because the skin is a compatibility layer, not
 * Anthropic itself. Recent parameters (`thinking: adaptive`,
 * `output_config.effort`) may not be plumbed through, and sending an
 * unsupported field is a 400 rather than a graceful ignore. So they default
 * OFF on OpenRouter and ON against Anthropic direct — opt in once verified,
 * rather than discovering it mid-demo.
 */

export type ProviderKind = 'anthropic' | 'openrouter';

export interface ProviderConfig {
  kind: ProviderKind;
  apiKey: string;
  /** Passed to the Anthropic SDK; undefined means Anthropic's default host. */
  baseURL?: string;
  model: string;
  capabilities: {
    /** `thinking: { type: 'adaptive' }` */
    adaptiveThinking: boolean;
    /** `output_config: { effort: 'high' }` */
    effort: boolean;
    /** `cache_control` breakpoints on the system prefix. */
    promptCaching: boolean;
  };
  /** Human-readable, for the health endpoint and startup logs. */
  label: string;
}

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api';

/**
 * Default OpenRouter slug. Tilde aliases always resolve to the newest model in
 * a family, so they do not go stale. Override with AGENT_MODEL.
 */
const OPENROUTER_DEFAULT_MODEL = '~anthropic/claude-sonnet-latest';
const ANTHROPIC_DEFAULT_MODEL = 'claude-opus-5';

const truthy = (v: string | undefined): boolean =>
  v === '1' || v?.toLowerCase() === 'true';

export class ProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderError';
  }
}

/**
 * Resolve the provider from the environment.
 *
 * OpenRouter wins when its key is present, because someone who set
 * OPENROUTER_API_KEY meant to use it.
 */
export function resolveProvider(env: NodeJS.ProcessEnv = process.env): ProviderConfig {
  const openrouterKey = env.OPENROUTER_API_KEY?.trim();
  const anthropicKey = env.ANTHROPIC_API_KEY?.trim();

  if (openrouterKey) {
    return {
      kind: 'openrouter',
      apiKey: openrouterKey,
      baseURL: env.OPENROUTER_BASE_URL?.trim() || OPENROUTER_BASE_URL,
      model: env.AGENT_MODEL?.trim() || OPENROUTER_DEFAULT_MODEL,
      capabilities: {
        // Opt-in: unverified against the skin. Flip on once a live turn proves
        // the parameter is accepted.
        adaptiveThinking: truthy(env.ENABLE_ADAPTIVE_THINKING),
        effort: truthy(env.ENABLE_EFFORT),
        promptCaching: truthy(env.ENABLE_PROMPT_CACHING),
      },
      label: `OpenRouter (${env.AGENT_MODEL?.trim() || OPENROUTER_DEFAULT_MODEL})`,
    };
  }

  if (anthropicKey) {
    const model = env.AGENT_MODEL?.trim() || ANTHROPIC_DEFAULT_MODEL;
    return {
      kind: 'anthropic',
      apiKey: anthropicKey,
      model,
      capabilities: { adaptiveThinking: true, effort: true, promptCaching: true },
      label: `Anthropic (${model})`,
    };
  }

  throw new ProviderError(
    'No model provider configured. Set one of these in .env:\n' +
      '  OPENROUTER_API_KEY=sk-or-...   (routes via OpenRouter\'s Anthropic-compatible endpoint)\n' +
      '  ANTHROPIC_API_KEY=sk-ant-...   (Anthropic direct)',
  );
}

/** True when a provider is configured, without throwing. Used by health checks. */
export function providerConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.OPENROUTER_API_KEY?.trim() || env.ANTHROPIC_API_KEY?.trim());
}

/**
 * Request fields that vary by provider capability.
 *
 * Precisely typed rather than `Record<string, unknown>` so that spreading this
 * into a request does not widen the literal types of its siblings — a wide
 * spread erases `stream: true` and collapses the SDK's return-type inference.
 *
 * Unsupported keys are absent rather than present-and-undefined: the API
 * rejects an unknown field, but never misses one that was simply not sent.
 */
export function capabilityParams(provider: ProviderConfig): {
  thinking?: { type: 'adaptive' };
  output_config?: { effort: 'high' };
} {
  return {
    ...(provider.capabilities.adaptiveThinking ? { thinking: { type: 'adaptive' as const } } : {}),
    ...(provider.capabilities.effort ? { output_config: { effort: 'high' as const } } : {}),
  };
}
