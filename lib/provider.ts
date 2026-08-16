/**
 * Model provider resolution.
 *
 * The agent talks the Anthropic Messages API. That can be served by Anthropic
 * directly, or by a compatibility endpoint that accepts and returns Anthropic's
 * exact wire format — OpenRouter's "Anthropic Skin" at https://openrouter.ai/api,
 * or Z.AI's at https://api.z.ai/api/anthropic. All three pass thinking blocks,
 * native tool use and streaming through untouched, so the SDK and the agent loop
 * are the same code; only the base URL, key and model slug change.
 *
 * Capability flags exist because a skin is a compatibility layer, not Anthropic
 * itself. Recent parameters (`thinking: adaptive`, `output_config.effort`) may
 * not be plumbed through, and the failure mode differs per host: OpenRouter 400s
 * on an unsupported field, while Z.AI silently ignores unknown top-level fields
 * (a bogus `thinking.type` returns 200) — which is worse, because an ignored
 * parameter looks like a working one. So flags default OFF on a skin and ON
 * against Anthropic direct: opt in once a live probe proves the parameter is
 * both accepted AND validated, rather than discovering it mid-demo.
 */

export type ProviderKind = 'anthropic' | 'openrouter' | 'zai';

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
const ZAI_BASE_URL = 'https://api.z.ai/api/anthropic';

/**
 * Default OpenRouter slug. Tilde aliases always resolve to the newest model in
 * a family, so they do not go stale. Override with AGENT_MODEL.
 */
const OPENROUTER_DEFAULT_MODEL = '~anthropic/claude-sonnet-latest';
const ANTHROPIC_DEFAULT_MODEL = 'claude-opus-5';

/**
 * Z.AI routes some slugs upward: a request for `glm-5.2` comes back tagged
 * `glm-5.3`, while `glm-4.6` echoes back unchanged. So the slug is a floor, not
 * a pin — read `response.model` if you need to know what actually served the
 * turn. `glm-5.3` is the newest as of this writing.
 */
const ZAI_DEFAULT_MODEL = 'glm-5.2';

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
 * First key present wins, most-specific first, because someone who set a
 * provider's key meant to use it. Note that AGENT_MODEL is shared across all
 * three branches: a slug left over from a previous provider (`~anthropic/...`
 * on Z.AI, `glm-5.2` on Anthropic direct) is a 4xx, so change it when you
 * change keys.
 */
export function resolveProvider(env: NodeJS.ProcessEnv = process.env): ProviderConfig {
  const zaiKey = env.ZAI_API_KEY?.trim();
  const openrouterKey = env.OPENROUTER_API_KEY?.trim();
  const anthropicKey = env.ANTHROPIC_API_KEY?.trim();

  if (zaiKey) {
    const model = env.AGENT_MODEL?.trim() || ZAI_DEFAULT_MODEL;
    return {
      kind: 'zai',
      apiKey: zaiKey,
      baseURL: env.ZAI_BASE_URL?.trim() || ZAI_BASE_URL,
      model,
      capabilities: {
        // Probed live against api.z.ai (see .env): effort is validated — a bogus
        // enum 400s — and caching is real, a repeated 1940-token prefix came
        // back as cache_read_input_tokens=1920. adaptiveThinking is NOT: a
        // bogus `thinking.type` also returns 200, so the field is ignored
        // rather than honored. GLM-5.x emits thinking blocks on its own anyway.
        adaptiveThinking: truthy(env.ENABLE_ADAPTIVE_THINKING),
        effort: truthy(env.ENABLE_EFFORT),
        promptCaching: truthy(env.ENABLE_PROMPT_CACHING),
      },
      label: `Z.AI (${model})`,
    };
  }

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
      '  ZAI_API_KEY=<id>.<secret>      (routes via Z.AI\'s Anthropic-compatible endpoint)\n' +
      '  OPENROUTER_API_KEY=sk-or-...   (routes via OpenRouter\'s Anthropic-compatible endpoint)\n' +
      '  ANTHROPIC_API_KEY=sk-ant-...   (Anthropic direct)',
  );
}

/** True when a provider is configured, without throwing. Used by health checks. */
export function providerConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(
    env.ZAI_API_KEY?.trim() || env.OPENROUTER_API_KEY?.trim() || env.ANTHROPIC_API_KEY?.trim(),
  );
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
