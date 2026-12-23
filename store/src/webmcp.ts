import type { WebMCP } from '@w3c/webmcp-polyfill';
import type { ToolInfo } from './tools.ts';

/**
 * The newest WebMCP draft registers tools on `window.toolManager` and nests what agents read under
 * `naturalLanguageProperties`. The W3C polyfill, and browsers with the earlier draft, register on
 * `document.modelContext`. This uses whichever is there.
 */
interface ToolManager {
  registerTool(
    tool: {
      name: string;
      naturalLanguageProperties: {
        title: string;
        description: string;
        inputSchema: object;
        outputSchema: object;
        annotations: WebMCP.ToolAnnotations;
      };
      execute: (input: Record<string, unknown>) => Promise<unknown>;
    },
    options: { signal: AbortSignal },
  ): Promise<void>;
}

/** Offers the shop's tools to browser agents until [signal] aborts. */
export async function registerTools(
  tools: readonly ToolInfo[],
  run: (name: string, input: Record<string, unknown>) => Promise<unknown>,
  signal: AbortSignal,
): Promise<void> {
  if (!isSecureContext) return;
  const native = (window as { toolManager?: ToolManager }).toolManager;
  if (!native && !('modelContext' in document)) await import('@w3c/webmcp-polyfill/auto');
  if (signal.aborted) return;
  await Promise.all(
    tools.map(({ name, title, description, inputSchema, hints }) => {
      const execute = (input: Record<string, unknown>) => run(name, input);
      const annotations = {
        readOnlyHint: hints.readOnly ?? false,
        consequentialHint: hints.consequential ?? false,
        untrustedContentHint: hints.untrusted ?? false,
      };
      const described = { title, description, inputSchema, annotations };
      if (!native) {
        return document.modelContext!.registerTool({ name, ...described, execute }, { signal });
      }
      const naturalLanguageProperties = { ...described, outputSchema: { type: 'object' } };
      return native.registerTool({ name, naturalLanguageProperties, execute }, { signal });
    }),
  );
}
