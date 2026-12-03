import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createOpencode } from "@opencode-ai/sdk/v2";
import { formatDuration } from "./report.mjs";

const TOOL_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const FINISH_NOW =
  "Stop investigating. Return your review now through the structured output, using what you have already found. An empty findings list is a valid answer.";

const NO_TOOLS = { read: false, grep: false, glob: false, list: false };

const SYSTEM_PROMPT =
  "You are a read-only code review agent. Follow the instructions in the user message exactly and answer only through the structured output.";

/** @param {number} maxSteps */
function reviewerAgent(maxSteps) {
  return {
    mode: "primary",
    prompt: SYSTEM_PROMPT,
    steps: maxSteps,
    permission: {
      read: { "*": "allow", "*.env": "deny", "*.env.*": "deny" },
      glob: "allow",
      grep: "allow",
      list: "allow",
      // No shell: the process environment holds the model key and the GitHub
      // token, and read/grep/glob cover everything a reviewer needs.
      bash: "deny",
      edit: "deny",
      webfetch: "deny",
      websearch: "deny",
      task: "deny",
      todowrite: "deny",
      question: "deny",
      external_directory: "deny",
      doom_loop: "deny",
      lsp: "deny",
      skill: "deny",
    },
  };
}

// The pinned `opencode` binary must win over any global install of another
// version, and the user-level Claude/skill discovery would add tokens that
// differ per machine.
function pinEnvironment() {
  process.env.PATH = `${join(TOOL_ROOT, "node_modules", ".bin")}:${process.env.PATH}`;
  process.env.OPENCODE_DISABLE_CLAUDE_CODE = "1";
  process.env.OPENCODE_DISABLE_EXTERNAL_SKILLS = "1";
  process.env.OPENCODE_DISABLE_AUTOUPDATE = "1";
}

// session.messages() fails server-side response validation when a json_schema
// format was requested, so usage is gathered from the event stream instead.
/**
 * @param {any} client
 * @param {AbortSignal} signal
 */
function collectAssistantMessages(client, signal) {
  /** @type {Map<string, Map<string, any>>} */
  const bySession = new Map();
  (async () => {
    try {
      const subscription = await client.event.subscribe({}, { signal });
      for await (const raw of subscription.stream) {
        const event = raw.payload ?? raw;
        if (event.type !== "message.updated" || event.properties?.info?.role !== "assistant") continue;
        const { sessionID, info } = event.properties;
        if (!bySession.has(sessionID)) bySession.set(sessionID, new Map());
        bySession.get(sessionID).set(info.id, info);
      }
    } catch {
      // the stream ends when the server closes
    }
  })();
  return bySession;
}

/** @param {{ info: any }[]} messages */
function sumUsage(messages) {
  const usage = { input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0, cost_usd: 0, model: /** @type {string | null} */ (null) };
  for (const { info } of messages) {
    if (info.role !== "assistant") continue;
    usage.input += info.tokens.input;
    usage.output += info.tokens.output;
    usage.reasoning += info.tokens.reasoning;
    usage.cache_read += info.tokens.cache.read;
    usage.cache_write += info.tokens.cache.write;
    usage.cost_usd += info.cost;
    usage.model = info.modelID;
  }
  return usage;
}

/**
 * @typedef {object} ReviewJob
 * @property {string} name
 * @property {string} prompt
 * @property {object} schema
 * @property {number} maxSteps
 */

/**
 * @param {any} client
 * @param {ReviewJob} job
 * @param {{ providerID: string, modelID: string }} model
 * @param {number} timeoutMs
 * @param {Map<string, Map<string, any>>} assistantMessages
 */
async function runJob(client, job, model, timeoutMs, assistantMessages) {
  const started = Date.now();
  const controller = new AbortController();
  let timedOut = false;
  /** @type {string[]} */
  const sessionIDs = [];
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
    for (const sessionID of sessionIDs) client.session.abort({ sessionID }).catch(() => {});
  }, timeoutMs);

  let status = "error";
  let reason = "no structured output";
  let output = null;
  try {
    const session = await client.session.create({ title: `pr-review ${job.name}` });
    const sessionID = session.data.id;
    sessionIDs.push(sessionID);
    // A reviewer that spends its step budget on tool calls ends without the
    // structured answer. The retry stays in the same session, so the context it
    // gathered is a cheap cache read, and takes its tools away so it must answer.
    const attempts = [
      { text: job.prompt, tools: undefined },
      { text: FINISH_NOW, tools: NO_TOOLS },
    ];
    for (const attempt of attempts) {
      const response = await client.session.prompt(
        {
          sessionID,
          agent: job.name,
          model,
          format: { type: "json_schema", schema: job.schema },
          tools: attempt.tools,
          parts: [{ type: "text", text: attempt.text }],
        },
        { signal: controller.signal },
      );
      const info = response.data?.info;
      if (response.error || !info) {
        reason = `request failed: ${JSON.stringify(response.error ?? "no response").slice(0, 300)}`;
        break;
      }
      if (info.structured && !info.error) {
        output = info.structured;
        status = "ok";
        reason = "";
        break;
      }
      reason = info.error ? `${info.error.name}: ${info.error.data?.message ?? ""}`.trim() : "no structured output";
      if (info.error && info.error.name !== "StructuredOutputError") break;
    }
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  } finally {
    clearTimeout(timer);
  }
  if (timedOut) {
    status = "timeout";
    reason = `no result after ${formatDuration(timeoutMs)}`;
    output = null;
  }

  await new Promise((resolve) => setTimeout(resolve, 300));
  const messages = sessionIDs.flatMap((id) => [...(assistantMessages.get(id)?.values() ?? [])].map((info) => ({ info })));
  const usage = sumUsage(messages);
  return {
    status,
    reason,
    output,
    model: usage.model,
    tokens: { input: usage.input, output: usage.output, reasoning: usage.reasoning, cache_read: usage.cache_read, cache_write: usage.cache_write },
    cost_usd: usage.cost_usd,
    latency_ms: Date.now() - started,
  };
}

/**
 * Runs every job in parallel against one opencode server. A failing job
 * yields a non-ok result; the call itself only rejects if the server cannot start.
 *
 * @param {object} input
 * @param {ReviewJob[]} input.jobs
 * @param {{ model: string, timeouts: { reviewerMs: number, heartbeatMs: number, serverStartMs: number } }} input.config
 * @param {string} input.cwd repository root the agents read from
 * @param {(line: string) => void} input.log
 * @returns {Promise<Map<string, Awaited<ReturnType<typeof runJob>>>>}
 */
export async function runJobs({ jobs, config, cwd, log }) {
  pinEnvironment();
  const [providerID, ...rest] = config.model.split("/");
  const model = { providerID, modelID: rest.join("/") };
  // The opencode server inherits the working directory it is spawned in.
  const previousCwd = process.cwd();
  process.chdir(cwd);
  let started;
  try {
    started = await createOpencode({
      port: 0,
      timeout: config.timeouts.serverStartMs,
      config: {
        model: config.model,
        share: "disabled",
        autoupdate: false,
        snapshot: false,
        instructions: [],
        lsp: false,
        formatter: false,
        agent: Object.fromEntries(jobs.map((job) => [job.name, reviewerAgent(job.maxSteps)])),
      },
    });
  } finally {
    process.chdir(previousCwd);
  }
  const { client, server } = started;

  const streamAbort = new AbortController();
  const assistantMessages = collectAssistantMessages(client, streamAbort.signal);
  const results = new Map();
  const startedAt = Date.now();
  const pending = new Set(jobs.map((j) => j.name));
  const heartbeat = setInterval(() => {
    for (const name of pending) log(`still reviewing: ${name} (${formatDuration(Date.now() - startedAt)})`);
  }, config.timeouts.heartbeatMs);
  try {
    await Promise.all(
      jobs.map(async (job) => {
        results.set(job.name, await runJob(client, job, model, config.timeouts.reviewerMs, assistantMessages));
        pending.delete(job.name);
      }),
    );
  } finally {
    clearInterval(heartbeat);
    streamAbort.abort();
    server.close();
  }
  return results;
}
