// One store event, start to finish:
//   gate (plain code) → orchestrator agent → specialists → Google Chat

import { trace } from "../rag/debug.js";
import { runAgent, type AgentStep, type ModelCall } from "../agent/loop.js";
import { ORCHESTRATOR_PROMPT, orchestratorTools, type TeamContext } from "./agents.js";
import type { InterestGate, StoreEvent } from "./events.js";
import type { Notification, Notifier } from "./google-chat.js";
import type { StoreApi } from "./store-api.js";

export type PipelineResult = {
  eventId: string;
  type: StoreEvent["type"];
  status: "ignored" | "notified" | "skipped" | "failed";
  reason: string;
  notification?: Notification;
  orchestratorSteps?: { tool: string; isError: boolean }[];
  modelCalls?: number;
  finishedAt: string;
};

export async function handleStoreEvent(
  event: StoreEvent,
  deps: { gate: InterestGate; store: StoreApi; notify: Notifier; callModel: ModelCall },
): Promise<PipelineResult> {
  trace("M1", "pipeline.ts › handleStoreEvent()", `event received: ${event.type}`, event);

  // Step 1: the gate. No AI, no cost. Most single views stop here.
  const decision = deps.gate.check(event);
  trace("M2", "events.ts › InterestGate.check()", `${decision.pass ? "PASS" : "STOP"}: ${decision.reason}`);
  if (!decision.pass) {
    return { eventId: event.id, type: event.type, status: "ignored", reason: decision.reason, finishedAt: new Date().toISOString() };
  }

  // Step 2: wake the orchestrator. It calls the specialists and the notifier through its tools.
  const ctx: TeamContext = { event, store: deps.store, notify: deps.notify, callModel: countCalls(deps.callModel), sent: [] };
  const briefing = [
    `Event: ${event.type}`,
    `Customer id: ${event.customerId}`,
    `Product id: ${event.productId}`,
    event.quantity ? `Quantity: ${event.quantity}` : null,
    `Time: ${event.at}`,
    `Why this reached you: ${decision.reason}`,
    `Recent signals for this customer + product: ${decision.signals.join(", ")}`,
  ].filter(Boolean).join("\n");

  const result = await runAgent({
    name: "orchestrator",
    system: ORCHESTRATOR_PROMPT,
    history: [],
    userMessage: briefing,
    tools: orchestratorTools,
    ctx,
    callModel: ctx.callModel,
    maxTurns: 8,
  });

  const notification = ctx.sent[0];
  const status = notification ? "notified" : result.stoppedEarly ? "failed" : "skipped";
  const reason = notification ? decision.reason : skipReason(result.steps) ?? result.answer;
  trace("M6", "pipeline.ts › done", `${status} · ${callCounter.get(ctx.callModel) ?? 0} model calls in total (all agents)`);

  return {
    eventId: event.id,
    type: event.type,
    status,
    reason,
    notification,
    orchestratorSteps: result.steps.map((s) => ({ tool: s.tool, isError: s.isError })),
    modelCalls: callCounter.get(ctx.callModel),
    finishedAt: new Date().toISOString(),
  };
}

function skipReason(steps: AgentStep[]): string | undefined {
  const skip = steps.find((s) => s.tool === "skip_notification");
  return skip ? String((skip.input as { reason?: string }).reason ?? "") : undefined;
}

// Counts model calls across ALL agents for one event: multi-agent systems multiply cost,
// so you want to see this number.
const callCounter = new WeakMap<ModelCall, number>();
function countCalls(call: ModelCall): ModelCall {
  const counted: ModelCall = async (params) => {
    callCounter.set(counted, (callCounter.get(counted) ?? 0) + 1);
    return call(params);
  };
  return counted;
}
