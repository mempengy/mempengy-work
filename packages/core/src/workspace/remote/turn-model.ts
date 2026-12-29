import { EventEmitter, on } from 'node:events';
import { BaseChatModel, type BaseChatModelCallOptions, type BindToolsInput } from '@langchain/core/language_models/chat_models';
import {
  AIMessageChunk,
  mapChatMessagesToStoredMessages,
  mapStoredMessagesToChatMessages,
  type BaseMessage,
  type AIMessageChunkFields
} from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { convertToOpenAITool } from '@langchain/core/utils/function_calling';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { TurnChannel, TurnRequest } from './turns';

interface ModelOptions extends BaseChatModelCallOptions {
  tools?: unknown[];
}

export class TurnModel extends BaseChatModel<ModelOptions> {
  private boundTools: unknown[] = [];

  constructor(
    private readonly channel: TurnChannel,
    private readonly model: string,
    private readonly variant?: string
  ) {
    super({ maxRetries: 0 });
  }

  _llmType() {
    return 'compute';
  }

  bindTools(tools: BindToolsInput[], options?: Partial<ModelOptions>) {
    const model = new TurnModel(this.channel, this.model, this.variant);
    model.boundTools = tools.map((tool) => convertToOpenAITool(tool));

    return model.withConfig(options ?? {});
  }

  async *_streamResponseChunks(messages: BaseMessage[], options: ModelOptions) {
    const chunks = new EventEmitter();
    const stream = on(chunks, 'chunk', { close: ['end'] });
    const request = this.channel.request(
      {
        kind: 'model',
        model: this.model,
        variant: this.variant,
        messages: mapChatMessagesToStoredMessages(messages),
        tools: options.tools ?? this.boundTools,
        toolChoice: options.tool_choice
      },
      (chunk) => chunks.emit('chunk', chunk)
    );
    void request.then(
      () => chunks.emit('end'),
      (failure) => chunks.emit('error', failure)
    );
    for await (const [fields] of stream) {
      const message = new AIMessageChunk(fields as AIMessageChunkFields);
      yield new ChatGenerationChunk({ message, text: typeof message.content === 'string' ? message.content : '' });
    }
  }

  async _generate(messages: BaseMessage[], options: ModelOptions): Promise<ChatResult> {
    let result: ChatGenerationChunk | undefined;
    for await (const chunk of this._streamResponseChunks(messages, options)) {
      result = result?.concat(chunk) ?? chunk;
    }

    if (!result) {
      throw new Error('The model returned no response.');
    }

    return { generations: [result] };
  }
}

export async function streamModel(
  model: BaseLanguageModel,
  request: Extract<TurnRequest, { kind: 'model' }>,
  signal: AbortSignal,
  send: (chunk: AIMessageChunkFields) => void
) {
  const chat = model as BaseChatModel;
  const bound = request.tools.length ? chat.bindTools!(request.tools as BindToolsInput[], { tool_choice: request.toolChoice }) : chat;
  const messages = mapStoredMessagesToChatMessages(request.messages);
  for await (const chunk of await bound.stream(messages, { signal })) {
    const response = chunk as AIMessageChunk;
    send({
      content: response.content,
      id: response.id,
      additional_kwargs: response.additional_kwargs,
      response_metadata: response.response_metadata,
      tool_call_chunks: response.tool_call_chunks,
      tool_calls: response.tool_calls,
      usage_metadata: response.usage_metadata
    });
  }
}
