import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentKey, type AgentInputs } from '../../src/main/agent/agent-key';

const base: AgentInputs = {
  workspace: '/w',
  model: 'anthropic:claude',
  helpers: ['', '', ''],
  variant: 'high',
  contextLimit: 200_000,
  permission: 'ask',
  mode: 'work',
  sandbox: { enabled: true, network: false },
  tools: ['t'],
  externalTools: ['a', 'b'],
  instructions: 'be brief',
  skillSources: ['/skills']
};

test('the same inputs share one agent', () => {
  assert.equal(agentKey(base), agentKey({ ...base, externalTools: [...base.externalTools], sandbox: { ...base.sandbox } }));
});

test('changing any input builds a new agent', () => {
  const changed: Partial<AgentInputs>[] = [
    { workspace: '/other' },
    { model: 'openai:gpt' },
    { variant: 'low' },
    { helpers: ['openai:mini', '', ''] },
    { helpers: ['', '', 'openai:mini'] },
    { contextLimit: 1 },
    { permission: 'auto' },
    { mode: 'code' },
    { sandbox: { enabled: false, network: false } },
    { sandbox: { enabled: true, network: true } },
    { sandbox: { enabled: true, network: false, registries: true } },
    { externalTools: ['a'] },
    { tools: ['t', 'huddle_start'] },
    { compactNow: true },
    { instructions: 'be long' },
    { skillSources: [] }
  ];
  for (const change of changed) {
    assert.notEqual(agentKey({ ...base, ...change }), agentKey(base), JSON.stringify(change));
  }
});

test('values that join into the same text do not collide', () => {
  assert.notEqual(agentKey({ ...base, externalTools: ['a,b'] }), agentKey({ ...base, externalTools: ['a', 'b'] }));
});

test('two inputs that differ only in the huddle hat give different agents', () => {
  assert.notEqual(agentKey({ ...base, role: 'critic:You are the Critic.' }), agentKey(base));
  assert.notEqual(agentKey({ ...base, role: 'critic:You are the Critic.' }), agentKey({ ...base, role: 'cfo:You are the CFO.' }));
});
