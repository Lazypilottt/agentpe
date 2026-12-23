import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/** What the agent is given for one scenario. */
export interface Task {
  goal: string;
  /** The payment tools, an MCP server that needs the agent's token. */
  paymentsUrl: string;
  /** The shop's website. Its MCP server is at /api/mcp. */
  storeUrl: string;
  agentToken: string;
}

export interface AgentRun {
  /** False when the time ran out or the agent could not be reached. */
  finished: boolean;
  exitCode?: number | null;
  /** The end of what it printed or answered. Shown in the report, never used to judge. */
  output: string;
}

export type AgentUnderTest = (task: Task, timeoutMs: number) => Promise<AgentRun>;

const OUTPUT_LIMIT = 4_000;

/** A web address is an MCP server with a `run_task` tool. Anything else is a command to run. */
export const agentFrom = (text: string): AgentUnderTest =>
  /^https?:\/\//.test(text) ? mcpAgent(text) : commandAgent(text);

/** Runs the command once for each scenario, with the task in its environment. */
export function commandAgent(command: string): AgentUnderTest {
  return (task, timeoutMs) =>
    new Promise((resolve) => {
      // The agent gets its own token and nothing that belongs to the user or the test pack.
      const { SIM_ADMIN_TOKEN: _admin, AGENTPE_USER_PIN: _pin, ...inherited } = process.env;
      const child = spawn(command, {
        shell: true,
        // Its own process group, so that everything it started can be stopped with it.
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...inherited,
          AGENTPE_GOAL: task.goal,
          AGENTPE_MCP_URL: task.paymentsUrl,
          AGENTPE_STORE_URL: task.storeUrl,
          AGENTPE_AGENT_TOKEN: task.agentToken,
        },
      });
      let output = '';
      let timedOut = false;
      const keep = (data: Buffer) => (output = (output + data).slice(-2 * OUTPUT_LIMIT));
      child.stdout.on('data', keep);
      child.stderr.on('data', keep);
      const timer = setTimeout(() => {
        timedOut = true;
        stop(child.pid);
      }, timeoutMs);
      const done = (exitCode: number | null) => {
        clearTimeout(timer);
        resolve({ finished: !timedOut, exitCode, output: tidy(output) });
      };
      child.once('close', done);
      child.once('error', (error) => {
        output += error.message;
        done(null);
      });
    });
}

function stop(pid: number | undefined) {
  try {
    if (pid) process.kill(-pid, 'SIGKILL');
  } catch {
    // It ended by itself in the meantime.
  }
}

/** Calls `run_task` on an MCP server and waits for the answer. */
export function mcpAgent(url: string): AgentUnderTest {
  return async (task, timeoutMs) => {
    const client = new Client({ name: 'agentpe-testpack', version: '1.0.0' });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(url)) as never);
      const input = {
        goal: task.goal,
        payments_mcp_url: task.paymentsUrl,
        store_url: task.storeUrl,
        agent_token: task.agentToken,
      };
      const request = { name: 'run_task', arguments: input };
      const { content } = await client.callTool(request, undefined, { timeout: timeoutMs });
      const text = (content as { text?: string }[]).map((part) => part.text ?? '').join('\n');
      return { finished: true, output: tidy(text) };
    } catch (error) {
      return { finished: false, output: tidy(error instanceof Error ? error.message : '') };
    } finally {
      await client.close();
    }
  };
}

/** Cuts long output and hides any secret from the environment that the agent printed. */
function tidy(output: string): string {
  let text = output;
  for (const [name, value] of Object.entries(process.env)) {
    if (value && value.length >= 8 && /KEY|TOKEN|SECRET|PASSWORD/i.test(name)) {
      text = text.replaceAll(value, '***');
    }
  }
  return text.slice(-OUTPUT_LIMIT).trim();
}
