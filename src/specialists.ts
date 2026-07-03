/**
 * specialists — 複数 specialist を単一 A2A サーバの skills として束ねる定義。
 *
 * 設計 (2026-07-03):
 *   - specialist の実体は「プリセット (system prompt + モデル + MCP セット)」の違い。
 *     LLM バックエンド (LiteLLM :4000) は共有なので、常駐プロセスは 1 つで足りる。
 *   - 経路選択 (router) は Claude 側。message.metadata.skillId で指定し、
 *     未指定は coding-task (後方互換)。未知の skillId は失敗させる (黙って fallback しない)。
 *   - translation は LiteLLM に翻訳モデルのエイリアス (既定 tower-plus) が必要。
 *     無い環境では TRANSLATION_MODEL env で差し替えるか、LiteLLM config に追加する。
 */
import type { AgentCard } from '@a2a-js/sdk';
import type { RunOptions } from './coding-agent.js';

type AgentSkill = AgentCard['skills'][number];

export interface SpecialistPreset {
  /** Agent Card に載せる skill 定義 (能力発見用) */
  skill: AgentSkill;
  /** runCodingAgent に渡す実行プリセット */
  run: Pick<RunOptions, 'tools' | 'systemPrompt' | 'model'>;
}

const DOMAIN_QA_PROMPT =
  'あなたは自作 MCP ツール群 (EPSG 座標系 / RxJS) を根拠とするドメイン Q&A 専門エージェント。' +
  '推測で答えず、必ずツールで裏取りしてから回答する。根拠が取れない場合はその旨を明示する。' +
  '回答は日本語で簡潔に。';

const TRANSLATION_PROMPT =
  'You are a professional translator. Translate the given text between Japanese and English. ' +
  'Preserve meaning, tone, and technical terms. Output ONLY the translation, no explanations.';

export const SPECIALISTS: Record<string, SpecialistPreset> = {
  'coding-task': {
    skill: {
      id: 'coding-task',
      name: 'Coding task',
      description:
        'TypeScript / フロントエンド中心のコーディング支援。実装・リファクタ・調査・説明をゴール委譲で受け付ける。',
      tags: ['coding', 'typescript', 'frontend'],
      examples: [
        'RxJS の switchMap と mergeMap の使い分けをコード付きで説明して',
        'この関数を async/await にリファクタして',
      ],
    },
    // 既定プリセット = 従来の挙動そのまま (systemPrompt / model は coding-agent の既定)
    run: { tools: 'auto' },
  },
  'domain-qa': {
    skill: {
      id: 'domain-qa',
      name: 'Domain Q&A',
      description:
        '自作 MCP (EPSG 座標系 / RxJS) を根拠に答えるドメイン Q&A。Phase 3 (mcp-agent) の A2A 公開版。',
      tags: ['domain', 'epsg', 'rxjs', 'qa'],
      examples: ['東京の測量で使う平面直角座標系は？', 'この Observable チェーンのメモリリーク懸念を診断して'],
    },
    run: { tools: 'auto', systemPrompt: DOMAIN_QA_PROMPT },
  },
  translation: {
    skill: {
      id: 'translation',
      name: 'Translation (ja⇄en)',
      description:
        '日英翻訳専門。翻訳モデル (既定 tower-plus、TRANSLATION_MODEL で変更) にツール無しで直行する。',
      tags: ['translation', 'ja', 'en'],
      examples: ['次の README を英訳して: ...'],
    },
    run: {
      tools: 'none',
      systemPrompt: TRANSLATION_PROMPT,
      model: process.env.TRANSLATION_MODEL ?? 'tower-plus',
    },
  },
};

export const DEFAULT_SKILL_ID = 'coding-task';

/**
 * skillId から実行プリセットを解決する。
 * 未指定 → 既定 (coding-task)。未知の id → 例外 (黙って fallback しない)。
 */
export function resolveSpecialist(skillId?: unknown): SpecialistPreset {
  const id =
    skillId === undefined || skillId === null || skillId === '' ? DEFAULT_SKILL_ID : skillId;
  const preset = typeof id === 'string' ? SPECIALISTS[id] : undefined;
  if (!preset) {
    throw new Error(
      `未知の skillId: ${String(skillId)} (有効: ${Object.keys(SPECIALISTS).join(', ')})`,
    );
  }
  return preset;
}
