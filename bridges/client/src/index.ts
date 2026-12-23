import type { Failure, PaymentResult, SwitchEvent } from './types.ts';

export * from './types.ts';
export * from './experimental.ts';

/** A refusal from the switch, with the rule that caused it when there is one. */
export class SwitchError extends Error {
  readonly status: number;
  readonly failure: Failure;

  constructor(status: number, failure: Failure) {
    super(failure.message);
    this.name = 'SwitchError';
    this.status = status;
    this.failure = failure;
  }
}

export interface ClientOptions {
  /** Where the switch is, such as http://localhost:8080. */
  baseUrl: string;
  /** A bank app session, an agent token, a merchant key or the admin token. Without one, read only. */
  token?: string | undefined;
  fetch?: typeof fetch;
  /** How long to wait for an answer. Without it, as long as it takes. */
  timeoutMs?: number;
}

/** Talks to the switch. Every change carries an idempotency key, so a repeat never pays twice. */
export class SwitchClient {
  readonly #options: ClientOptions;

  constructor(options: ClientOptions) {
    this.#options = options;
  }

  as(token: string | undefined): SwitchClient {
    return new SwitchClient({ ...this.#options, token });
  }

  get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return this.#send<T>('GET', path, { signal });
  }

  /** Pass your own [key] to repeat a request safely after a timeout. */
  post<T>(path: string, body: object = {}, key?: string): Promise<T> {
    return this.#send<T>('POST', path, { body, key });
  }

  put<T>(path: string, body: object, key?: string): Promise<T> {
    return this.#send<T>('PUT', path, { body, key });
  }

  /** A payment. A refused payment is an answer, not an exception: look at `result`. */
  async pay(path: string, body: object, key?: string): Promise<PaymentResult> {
    const { status, json } = await this.#exchange('POST', path, { body, key });
    if (status < 400 || 'result' in json) return json as unknown as PaymentResult;
    throw refusal(status, json);
  }

  async #send<T>(method: string, path: string, request: Request): Promise<T> {
    const { status, json } = await this.#exchange(method, path, request);
    if (status >= 400) throw refusal(status, json);
    return json as T;
  }

  async #exchange(method: string, path: string, { body, key, signal }: Request) {
    const headers: Record<string, string> = this.#headers();
    if (body) {
      headers['Content-Type'] = 'application/json';
      headers['Idempotency-Key'] = key ?? crypto.randomUUID();
    }
    const { baseUrl, fetch: send = fetch, timeoutMs } = this.#options;
    const response = await send(baseUrl + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : null,
      signal: signal ?? (timeoutMs ? AbortSignal.timeout(timeoutMs) : null),
    });
    const text = await response.text();
    try {
      return { status: response.status, json: JSON.parse(text) as Record<string, unknown> };
    } catch {
      throw new SwitchError(response.status, {
        code: 'bad_response',
        message: `The switch gave an unreadable answer (HTTP ${response.status}).`,
      });
    }
  }

  #headers(): Record<string, string> {
    return this.#options.token ? { Authorization: `Bearer ${this.#options.token}` } : {};
  }

  /**
   * Live events, starting after event [after] or from now on. Reconnects until [signal] aborts.
   * [onOpen] runs each time a connection is made, which is the moment to refresh what you show.
   */
  async *events(
    options: { after?: number; signal?: AbortSignal; onOpen?: () => void } = {},
  ): AsyncGenerator<SwitchEvent> {
    const { signal, onOpen } = options;
    let last = options.after;
    while (!signal?.aborted) {
      try {
        const query = last === undefined ? '' : `?after=${last}`;
        const send = this.#options.fetch ?? fetch;
        const response = await send(`${this.#options.baseUrl}/events/stream${query}`, {
          headers: this.#headers(),
          signal: signal ?? null,
        });
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
        onOpen?.();
        for await (const event of parseEvents(response.body)) {
          last = event.id;
          yield event;
        }
      } catch {
        if (signal?.aborted) return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

interface Request {
  body?: object;
  key?: string | undefined;
  signal?: AbortSignal | undefined;
}

function refusal(status: number, json: Record<string, unknown>): SwitchError {
  const failure = json['error'] as Failure | undefined;
  return new SwitchError(
    status,
    failure ?? { code: 'unknown', message: `The switch answered with HTTP ${status}.` },
  );
}

/** Reads a server-sent event stream. Only `data:` lines matter here; IDs are inside the data. */
export async function* parseEvents(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<SwitchEvent> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        const data = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (data) yield JSON.parse(data) as SwitchEvent;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** ₹1,23,456.50, with paise only when there are any. */
export function rupees(paise: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
  }).format(paise / 100);
}

/** An amount for an agent: rupees to read and paise to calculate with. */
export function money<Name extends string>(name: Name, paise: number) {
  return { [name]: rupees(paise), [`${name}_paise`]: paise } as Record<Name, string> &
    Record<`${Name}_paise`, number>;
}
