import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GoogleProvider, toGeminiSchema } from '@mempengy/core/agent/providers';

test('toGeminiSchema converts const and nullable type arrays inside oneOf (artifact_block shape)', () => {
  const input = {
    type: 'object',
    properties: {
      artifact_id: { type: 'number' },
      base_revision: { type: 'integer' },
      operations: {
        type: 'array',
        minItems: 1,
        items: {
          oneOf: [
            {
              type: 'object',
              properties: {
                op: { type: 'string', const: 'insert' },
                after: { type: ['string', 'null'], description: 'Block id or null' },
                markdown: { type: 'string' }
              },
              required: ['op', 'after', 'markdown'],
              additionalProperties: false
            },
            {
              type: 'object',
              properties: {
                op: { type: 'string', const: 'delete' },
                block_id: { type: 'string' }
              },
              required: ['op', 'block_id'],
              additionalProperties: false
            }
          ]
        }
      }
    },
    required: ['artifact_id', 'base_revision', 'operations']
  };

  assert.deepEqual(toGeminiSchema(input), {
    type: 'object',
    properties: {
      artifact_id: { type: 'number' },
      base_revision: { type: 'integer' },
      operations: {
        type: 'array',
        minItems: 1,
        items: {
          oneOf: [
            {
              type: 'object',
              properties: {
                op: { type: 'string', enum: ['insert'] },
                after: { type: 'string', nullable: true, description: 'Block id or null' },
                markdown: { type: 'string' }
              },
              required: ['op', 'after', 'markdown']
            },
            {
              type: 'object',
              properties: {
                op: { type: 'string', enum: ['delete'] },
                block_id: { type: 'string' }
              },
              required: ['op', 'block_id']
            }
          ]
        }
      }
    },
    required: ['artifact_id', 'base_revision', 'operations']
  });
});

test('toGeminiSchema drops non-Gemini JSON Schema keywords and normalizes multi-type arrays', () => {
  const input = {
    type: 'object',
    uniqueItems: true,
    properties: {
      value: { type: ['string', 'number', 'null'] },
      limit: { anyOf: [{ type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 100 }, { type: 'null' }] }
    }
  };

  assert.deepEqual(toGeminiSchema(input), {
    type: 'object',
    properties: {
      value: { nullable: true, anyOf: [{ type: 'string' }, { type: 'number' }] },
      limit: { anyOf: [{ type: 'number' }, { type: 'null' }] }
    }
  });
});

test('toGeminiSchema keeps property names called type, const, and exclusiveMinimum', () => {
  const input = {
    type: 'object',
    properties: {
      type: { type: 'string' },
      const: { type: 'string', const: 'fixed' },
      exclusiveMinimum: { type: 'number', exclusiveMinimum: 0 }
    }
  };

  assert.deepEqual(toGeminiSchema(input), {
    type: 'object',
    properties: {
      type: { type: 'string' },
      const: { type: 'string', enum: ['fixed'] },
      exclusiveMinimum: { type: 'number' }
    }
  });
});

test('toGeminiSchema avoids empty string enums and handles non-string const values', () => {
  assert.deepEqual(toGeminiSchema({ const: '' }), { type: 'string' });
  assert.deepEqual(toGeminiSchema({ const: 42 }), { type: 'number' });
  assert.deepEqual(toGeminiSchema({ const: true }), { type: 'boolean' });
  assert.deepEqual(toGeminiSchema({ const: null }), { nullable: true });
});

test('GoogleProvider converts tool declarations and responseSchema before sending', async () => {
  const provider = new GoogleProvider();
  const model = (await provider.createChatModel('gemini-2.5-flash', '', { apiKey: 'test-key' })) as unknown as {
    client: {
      generateContent: (request: unknown, options?: object) => Promise<unknown>;
      generateContentStream: (request: unknown, options?: object) => Promise<{ response: Promise<unknown> }>;
    };
  };

  const captured: unknown[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    if (typeof init?.body === 'string') {
      captured.push(JSON.parse(init.body));
    }

    return new Response('data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' }
    });
  };

  try {
    const request = {
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      tools: [
        {
          functionDeclarations: [
            {
              name: 'artifact_block',
              parameters: {
                type: 'object',
                properties: {
                  op: { type: 'string', const: 'insert' },
                  after: { type: ['string', 'null'] },
                  count: { anyOf: [{ type: 'number', exclusiveMinimum: 0 }] }
                }
              }
            }
          ]
        }
      ],
      generationConfig: {
        responseSchema: {
          type: 'object',
          properties: { kind: { type: 'string', const: 'ok' } }
        }
      }
    };

    const result = await model.client.generateContentStream(request);
    await result.response;

    assert.equal(captured.length, 1);
    const body = captured[0] as {
      tools: [{ functionDeclarations: [{ parameters: Record<string, unknown> }] }];
      generationConfig: { responseSchema: Record<string, unknown> };
    };
    assert.deepEqual(body.tools[0].functionDeclarations[0].parameters, {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['insert'] },
        after: { type: 'string', nullable: true },
        count: { anyOf: [{ type: 'number' }] }
      }
    });
    assert.deepEqual(body.generationConfig.responseSchema, {
      type: 'object',
      properties: { kind: { type: 'string', enum: ['ok'] } }
    });
    // Caller's input object stays untouched.
    assert.equal(request.tools[0].functionDeclarations[0].parameters.properties.op.const, 'insert');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
