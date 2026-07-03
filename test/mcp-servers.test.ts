/**
 * parseMcpServers (MCP_SERVERS env の書式) の unit テスト。
 * 実行: npm test  (= tsx --test "test/*.test.ts")
 * ネットワーク・neko8 不要 (純粋関数のみ)。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMcpServers } from '../src/coding-agent.js';

test('単一エントリ: name=command', () => {
  assert.deepEqual(parseMcpServers('rxjs=rxjs-mcp'), {
    rxjs: { transport: 'stdio', command: 'rxjs-mcp', args: [] },
  });
});

test('複数エントリ: カンマ区切り (npm i -g bin の常用構成)', () => {
  assert.deepEqual(parseMcpServers('rxjs=rxjs-mcp,epsg=epsg-mcp'), {
    rxjs: { transport: 'stdio', command: 'rxjs-mcp', args: [] },
    epsg: { transport: 'stdio', command: 'epsg-mcp', args: [] },
  });
});

test('args 付き: command の後ろを空白区切りで args に分解', () => {
  assert.deepEqual(parseMcpServers('rxjs=node /path/to/dist/index.js'), {
    rxjs: { transport: 'stdio', command: 'node', args: ['/path/to/dist/index.js'] },
  });
});

test('空白・末尾カンマに寛容', () => {
  assert.deepEqual(parseMcpServers(' rxjs = rxjs-mcp , '), {
    rxjs: { transport: 'stdio', command: 'rxjs-mcp', args: [] },
  });
});

test('書式不正 (= 無し) は例外 = 黙って無効化しない', () => {
  assert.throws(() => parseMcpServers('rxjs-mcp'), /書式不正/);
});

test('command 空は例外', () => {
  assert.throws(() => parseMcpServers('rxjs='), /command がありません/);
});

test('name 重複は例外', () => {
  assert.throws(() => parseMcpServers('rxjs=a,rxjs=b'), /重複/);
});

test('実質空 (カンマのみ) は例外', () => {
  assert.throws(() => parseMcpServers(' , '), /空です/);
});
