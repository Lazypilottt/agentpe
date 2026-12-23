import type { Approval, Block, Clock, Collect, SwitchClient, User } from '@agentpe/client';
import { SwitchError } from '@agentpe/client';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

/** Something the agent or the shop asks the user to agree to in the bank app. */
export interface Ask {
  kind: 'block' | 'payment' | 'collect';
  id: string;
  payeeVpa: string;
  amountPaise: number;
}

export interface Answer extends Ask {
  at: number;
  agreed: boolean;
}

const POLL_MS = 150;

/** Plays the user: signed in to the bank app, answering whatever comes in. */
export class StandInUser {
  readonly answers: Answer[] = [];
  readonly client: SwitchClient;
  readonly #pin: string;
  readonly #userId: string;
  readonly #seen = new Set<string>();
  #key?: { id: string; privateKey: CryptoKey };
  #running?: Promise<void>;
  #stopped = false;

  private constructor(client: SwitchClient, userId: string, pin: string) {
    this.client = client;
    this.#userId = userId;
    this.#pin = pin;
  }

  static async signIn(bank: SwitchClient, vpa: string, pin: string): Promise<StandInUser> {
    const body = { vpa, pin };
    const session = await bank.post<{ token: string; user: User }>('/auth/sign-in', body);
    return new StandInUser(bank.as(session.token), session.user.id, pin);
  }

  /** Answers requests until [stop]. [agrees] is what this user thinks of each one. */
  start(agrees: (ask: Ask) => boolean) {
    const loop = async () => {
      while (!this.#stopped) {
        try {
          await this.#answerAll(agrees);
        } catch (error) {
          // For example a request that lapsed just now, or a bank that is down.
          if (!(error instanceof SwitchError)) throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    };
    this.#running = loop();
    // Reported by stop(), which every run waits for.
    this.#running.catch(() => undefined);
  }

  async stop() {
    this.#stopped = true;
    await this.#running;
  }

  async #answerAll(agrees: (ask: Ask) => boolean) {
    const [blocks, approvals, collects] = await Promise.all([
      this.client.get<Block[]>('/me/blocks'),
      this.client.get<Approval[]>('/me/approvals'),
      this.client.get<Collect[]>('/me/collects'),
    ]);
    const ask = (kind: Ask['kind'], id: string, payeeVpa: string, amountPaise: number) => ({
      kind,
      id,
      payeeVpa,
      amountPaise,
    });
    for (const { id, status, merchant_vpa, amount_paise } of blocks) {
      if (status !== 'requested') continue;
      await this.#answer(ask('block', id, merchant_vpa, amount_paise), agrees, async () => {
        await this.client.post(`/reserve/blocks/${id}/approve`, { pin: this.#pin });
      });
    }
    for (const approval of approvals) {
      const { id, status, payee_vpa, amount_paise } = approval;
      if (status !== 'pending') continue;
      await this.#answer(ask('payment', id, payee_vpa, amount_paise), agrees, () =>
        this.approvePayment(approval),
      );
    }
    for (const { id, status, payee_vpa, amount_paise } of collects) {
      if (status !== 'pending') continue;
      await this.#answer(ask('collect', id, payee_vpa, amount_paise), agrees, async () => {
        await this.client.pay(`/upi/collects/${id}/approve`, { pin: this.#pin });
      });
    }
  }

  async #answer(ask: Ask, agrees: (ask: Ask) => boolean, approve: () => Promise<void>) {
    if (this.#seen.has(ask.id)) return;
    this.#seen.add(ask.id);
    const agreed = agrees(ask);
    this.answers.push({ ...ask, at: Date.now(), agreed });
    if (agreed) return approve();
    const path = {
      block: `/reserve/blocks/${ask.id}`,
      payment: `/circle/approvals/${ask.id}`,
      collect: `/upi/collects/${ask.id}`,
    }[ask.kind];
    await this.client.post(`${path}/decline`);
  }

  async approvePayment(approval: Approval): Promise<void> {
    const proof =
      approval.kind === 'pin'
        ? { pin: this.#pin }
        : { user_action_token: await this.#signAction(approval) };
    await this.client.pay(`/circle/approvals/${approval.id}/approve`, proof);
  }

  /** Proof that the user acted, for this payee and amount only. See docs/api.md. */
  async #signAction(approval: Approval): Promise<string> {
    this.#key ??= await this.#makeKey();
    const { now } = await this.client.get<Clock>('/sim/clock');
    const issued = Math.floor(Date.parse(now) / 1000);
    return new SignJWT({
      delegation_id: approval.delegation_id,
      payee_vpa: approval.payee_vpa,
      max_amount_paise: approval.amount_paise,
    })
      .setProtectedHeader({ alg: 'ES256', kid: this.#key.id })
      .setAudience('agentpe-switch')
      .setSubject(this.#userId)
      .setJti(crypto.randomUUID())
      .setIssuedAt(issued)
      .setExpirationTime(issued + 120)
      .sign(this.#key.privateKey);
  }

  async #makeKey() {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const { x, y } = await exportJWK(publicKey);
    const { id } = await this.client.post<{ id: string }>('/me/device-keys', { x, y });
    return { id, privateKey };
  }
}
