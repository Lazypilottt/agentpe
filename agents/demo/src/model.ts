import Anthropic from '@anthropic-ai/sdk';

/** An open model that runs on an ordinary computer without a graphics card. */
export const DEFAULT_MODEL = 'gpt-oss:20b';

/** Only a model with this name uses the Claude API, which costs real money. */
export const costsMoney = (model: string) => model.startsWith('claude-');

const OLLAMA = 'http://localhost:11434';

/** Tokens that a shopping trip needs. Ollama's usual 4,096 would silently cut off its beginning. */
const NEEDED = 32_000;

/** Every other model runs in Ollama, which accepts the same requests and is free. */
export function clientFor(model: string, localUrl = OLLAMA): Anthropic {
  if (costsMoney(model)) return new Anthropic();
  // The key is a placeholder. A real one in the environment must not go to another server.
  return new Anthropic({ baseURL: localUrl, apiKey: 'ollama', authToken: null, maxRetries: 1 });
}

/** The settings each kind of model understands. */
export function settingsFor(model: string) {
  if (costsMoney(model)) {
    return {
      max_tokens: 16_000,
      betas: ['server-side-fallback-2026-07-01', 'thinking-display-updates-2026-08-18'],
      fallbacks: 'default' as const,
      thinking: { type: 'adaptive' as const, display: 'updates' as const },
      output_config: { effort: 'medium' as const },
      cache_control: { type: 'ephemeral' as const },
    };
  }
  // Without a graphics card, thinking takes many minutes for each step.
  return { max_tokens: 4_000, thinking: { type: 'disabled' as const } };
}

/** Loads a local model and says what to do if it cannot be used. */
export async function prepare(model: string, localUrl = OLLAMA): Promise<void> {
  if (costsMoney(model)) return;
  const ask = (path: string, body?: object) =>
    fetch(localUrl + path, body && { method: 'POST', body: JSON.stringify(body) }).catch(
      (cause: unknown) => {
        const start = `OLLAMA_CONTEXT_LENGTH=${NEEDED} ollama serve`;
        throw new Error(`Ollama is not running at ${localUrl}. Start it with: ${start}`, { cause });
      },
    );
  const loaded = await ask('/api/generate', { model, stream: false });
  if (loaded.status === 404) {
    throw new Error(`Ollama does not have this model yet. Get it with: ollama pull ${model}`);
  }
  if (!loaded.ok) throw new Error(`Ollama could not load ${model}: ${await loaded.text()}`);
  const { models } = (await (await ask('/api/ps')).json()) as {
    models: { name: string; context_length?: number }[];
  };
  const room = models.find(({ name }) => name === model || name === `${model}:latest`);
  if ((room?.context_length ?? NEEDED) < NEEDED) {
    throw new Error(
      `Ollama gives the model ${room!.context_length} tokens, and a shopping trip needs ${NEEDED}. Raise the context length in Ollama's settings, or start it with: OLLAMA_CONTEXT_LENGTH=${NEEDED} ollama serve`,
    );
  }
}
