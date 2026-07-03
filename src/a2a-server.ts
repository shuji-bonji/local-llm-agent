/**
 * a2a-server — 層2: UC-6 コーディングエージェントを A2A プロトコルで公開する
 *
 * 構成:
 *   [このプロセス]
 *     ├─ A2A サーバ (@a2a-js/sdk + express)  ← Claude / 他エージェントの入口
 *     │    GET  /.well-known/agent-card.json   能力発見
 *     │    POST /a2a/jsonrpc                    message/send, message/stream, tasks/get, tasks/cancel
 *     └─ CodingAgentExecutor → runCodingAgent() (層1, LangGraph.js)
 *          └─ neko8 LiteLLM :4000 (gemma-smart) + MCP ツール群
 *
 * 判断の主体は neko8 側 (このプロセス内のエージェント)。Claude はゴールを渡すだけ。
 *
 * 使い方:
 *   npm run a2a            # :41241 で起動
 *   curl http://localhost:41241/.well-known/agent-card.json
 *
 * env:
 *   A2A_PORT          待受ポート (既定 41241)
 *   A2A_PUBLIC_URL    Agent Card に載せる公開 URL (既定 http://localhost:${port})
 *   OPENAI_BASE_URL / MODEL_NAME ...  層1 が neko8 を叩くための設定 (coding-agent.ts 参照)
 */
import 'dotenv/config';
import express from 'express';
import { randomUUID } from 'node:crypto';
import type {
  AgentCard,
  Task,
  TaskStatusUpdateEvent,
  TaskArtifactUpdateEvent,
} from '@a2a-js/sdk';
import {
  type AgentExecutor,
  type RequestContext,
  type ExecutionEventBus,
  DefaultRequestHandler,
  InMemoryTaskStore,
} from '@a2a-js/sdk/server';
import {
  agentCardHandler,
  jsonRpcHandler,
  UserBuilder,
} from '@a2a-js/sdk/server/express';
import { runCodingAgent } from './coding-agent.js';
import { SPECIALISTS, resolveSpecialist } from './specialists.js';

const PORT = Number(process.env.A2A_PORT ?? 41241);
const PUBLIC_URL = process.env.A2A_PUBLIC_URL ?? `http://localhost:${PORT}`;
const JSONRPC_PATH = '/a2a/jsonrpc';
// orphan 対策②: クライアントが接続を切っても走り続けるタスクを TTL で自動中断
const TASK_TTL_MS = Number(process.env.A2A_TASK_TTL_MS ?? 600_000);

// ---- Agent Card: 能力発見の入口 ----
export const codingAgentCard: AgentCard = {
  name: 'neko8-agent',
  description:
    'neko8 (M1 Pro) 上で動くローカル specialist 束ね (単一常駐・複数 skill)。' +
    'message.metadata.skillId で coding-task / domain-qa / translation を選択 (未指定は coding-task)。',
  protocolVersion: '0.3.0',
  version: '0.2.0',
  url: `${PUBLIC_URL}${JSONRPC_PATH}`,
  preferredTransport: 'JSONRPC',
  capabilities: { streaming: true, pushNotifications: false },
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/plain'],
  skills: Object.values(SPECIALISTS).map((s) => s.skill),
};

// ---- 層2 → 層1 の接着: Task ライフサイクルを回しつつ runCodingAgent を起動 ----
export class CodingAgentExecutor implements AgentExecutor {
  private cancelled = new Set<string>();
  // orphan 対策①: 実行中タスクの AbortController。tasks/cancel や TTL からループを即中断する
  private controllers = new Map<string, AbortController>();

  public cancelTask = async (taskId: string): Promise<void> => {
    this.cancelled.add(taskId);
    this.controllers.get(taskId)?.abort();
  };

  public async execute(
    ctx: RequestContext,
    bus: ExecutionEventBus,
  ): Promise<void> {
    const { taskId, contextId, userMessage, task } = ctx;

    // 1. 初回なら Task を submitted で起こす
    if (!task) {
      const initial: Task = {
        kind: 'task',
        id: taskId,
        contextId,
        status: { state: 'submitted', timestamp: new Date().toISOString() },
        history: [userMessage],
      };
      bus.publish(initial);
    }

    // 2. ユーザ入力 (text part) を取り出す
    const userText = (userMessage.parts ?? [])
      .filter((p): p is { kind: 'text'; text: string } => p.kind === 'text')
      .map((p) => p.text)
      .join('\n')
      .trim();

    if (!userText) {
      bus.publish(failed(taskId, contextId, 'text part が空です'));
      bus.finished();
      return;
    }

    const working = (note: string) =>
      bus.publish({
        kind: 'status-update',
        taskId,
        contextId,
        status: {
          state: 'working',
          timestamp: new Date().toISOString(),
          message: {
            kind: 'message',
            messageId: randomUUID(),
            role: 'agent',
            parts: [{ kind: 'text', text: note }],
            contextId,
            taskId,
          },
        },
        final: false,
      } satisfies TaskStatusUpdateEvent);

    // 2.5 skillId → specialist プリセット解決 (未知の id は失敗させる)
    let preset;
    try {
      preset = resolveSpecialist(userMessage.metadata?.skillId);
    } catch (e) {
      bus.publish(failed(taskId, contextId, e instanceof Error ? e.message : String(e)));
      bus.finished();
      return;
    }

    working(`working (skill=${preset.skill.id})`);

    const controller = new AbortController();
    this.controllers.set(taskId, controller);
    const ttl = setTimeout(() => {
      console.error(`[a2a] task ${taskId} が TTL ${TASK_TTL_MS}ms を超過 → abort (orphan 対策)`);
      this.cancelTask(taskId);
    }, TASK_TTL_MS);

    try {
      // 3. 層1 (自律ループ) を起動。進捗は status-update へ中継
      const result = await runCodingAgent(userText, {
        onStatus: working,
        ...preset.run,
        signal: controller.signal,
      });

      if (this.cancelled.has(taskId)) {
        bus.publish({
          kind: 'status-update',
          taskId,
          contextId,
          status: { state: 'canceled', timestamp: new Date().toISOString() },
          final: true,
        } satisfies TaskStatusUpdateEvent);
        bus.finished();
        this.cancelled.delete(taskId);
        return;
      }

      // 4. 成果物を artifact として返す
      bus.publish({
        kind: 'artifact-update',
        taskId,
        contextId,
        artifact: {
          artifactId: 'coding-result',
          name: 'answer.md',
          parts: [{ kind: 'text', text: result.text }],
        },
      } satisfies TaskArtifactUpdateEvent);

      // 5. completed (rounds / tools をメタに残す)
      bus.publish({
        kind: 'status-update',
        taskId,
        contextId,
        status: { state: 'completed', timestamp: new Date().toISOString() },
        metadata: {
          skill: preset.skill.id,
          rounds: result.rounds,
          tools: result.tools,
          tokens: result.tokens,
        },
        final: true,
      } satisfies TaskStatusUpdateEvent);
      bus.finished();
    } catch (e) {
      // abort 起因 (tasks/cancel or TTL) は failed でなく canceled として畳む
      if (this.cancelled.has(taskId)) {
        bus.publish({
          kind: 'status-update',
          taskId,
          contextId,
          status: { state: 'canceled', timestamp: new Date().toISOString() },
          final: true,
        } satisfies TaskStatusUpdateEvent);
        this.cancelled.delete(taskId);
      } else {
        bus.publish(
          failed(taskId, contextId, e instanceof Error ? e.message : String(e)),
        );
      }
      bus.finished();
    } finally {
      clearTimeout(ttl);
      this.controllers.delete(taskId);
    }
  }
}

function failed(
  taskId: string,
  contextId: string,
  msg: string,
): TaskStatusUpdateEvent {
  return {
    kind: 'status-update',
    taskId,
    contextId,
    status: {
      state: 'failed',
      timestamp: new Date().toISOString(),
      message: {
        kind: 'message',
        messageId: randomUUID(),
        role: 'agent',
        parts: [{ kind: 'text', text: msg }],
        contextId,
        taskId,
      },
    },
    final: true,
  };
}

/** Express アプリを組み立てる (テストから executor を差し替えられるよう関数化) */
export function buildApp(executor: AgentExecutor = new CodingAgentExecutor()) {
  const handler = new DefaultRequestHandler(
    codingAgentCard,
    new InMemoryTaskStore(),
    executor,
  );
  const app = express();
  app.use(
    '/.well-known/agent-card.json',
    agentCardHandler({ agentCardProvider: handler }),
  );
  app.use(
    JSONRPC_PATH,
    jsonRpcHandler({ requestHandler: handler, userBuilder: UserBuilder.noAuthentication }),
  );
  return app;
}

// 直接起動時のみ listen (import 時は副作用なし)
if (import.meta.url === `file://${process.argv[1]}`) {
  buildApp().listen(PORT, () => {
    console.error(`🚀 neko8-coding-agent (A2A) on ${PUBLIC_URL}`);
    console.error(`   card: ${PUBLIC_URL}/.well-known/agent-card.json`);
    console.error(`   rpc : ${PUBLIC_URL}${JSONRPC_PATH}`);
  });
}
