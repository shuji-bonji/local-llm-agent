/**
 * specialists (skill dispatch) の unit テスト。
 * 実行: npm test  (ネットワーク・neko8 不要)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SPECIALISTS, DEFAULT_SKILL_ID, resolveSpecialist } from '../src/specialists.js';

test('skill id と Agent Card 定義が一致している', () => {
  for (const [id, preset] of Object.entries(SPECIALISTS)) {
    assert.equal(preset.skill.id, id, `key と skill.id の不一致: ${id}`);
  }
});

test('未指定 / 空は既定 (coding-task) に解決 = 後方互換', () => {
  assert.equal(resolveSpecialist(undefined).skill.id, DEFAULT_SKILL_ID);
  assert.equal(resolveSpecialist(null).skill.id, DEFAULT_SKILL_ID);
  assert.equal(resolveSpecialist('').skill.id, DEFAULT_SKILL_ID);
});

test('既知の skillId はそのプリセットに解決', () => {
  assert.equal(resolveSpecialist('domain-qa').skill.id, 'domain-qa');
  assert.equal(resolveSpecialist('translation').skill.id, 'translation');
});

test('未知の skillId は例外 = 黙って fallback しない', () => {
  assert.throws(() => resolveSpecialist('no-such-skill'), /未知の skillId/);
  assert.throws(() => resolveSpecialist(42), /未知の skillId/);
});

test('coding-task は従来挙動 (prompt/model 上書きなし)', () => {
  const run = resolveSpecialist('coding-task').run;
  assert.equal(run.tools, 'auto');
  assert.equal(run.systemPrompt, undefined);
  assert.equal(run.model, undefined);
});

test('translation はツール無し + 翻訳モデル', () => {
  const run = resolveSpecialist('translation').run;
  assert.equal(run.tools, 'none');
  assert.ok(run.model && run.model.length > 0);
});
