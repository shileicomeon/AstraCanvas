import type { AiProvider } from '@/types';
import { localEndpoint } from './localEndpoints';

type Connection = Pick<AiProvider, 'kind' | 'baseUrl' | 'apiKey'>;

export function localProxyRoute(provider: Pick<AiProvider, 'kind' | 'baseUrl'>) {
  const loopback = typeof window !== 'undefined' && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  if (loopback && provider.kind !== 'anthropic') return localEndpoint(provider.baseUrl)?.path;
}

let proxyStatus: Promise<boolean> | undefined;
export function localProxyAvailable() {
  proxyStatus ??= fetch('/__local-model/status', { cache: 'no-store' })
    .then((response) => response.status === 204 && response.headers.get('x-productspace-local-model') === '1')
    .catch(() => false);
  return proxyStatus;
}

async function providerEndpoint(provider: Pick<AiProvider, 'kind' | 'baseUrl'>): Promise<string> {
  const path = localProxyRoute(provider);
  if (path && await localProxyAvailable()) return path;
  return provider.baseUrl.trim().replace(/\/+$/, '');
}

export function canConnect(provider: Connection & { model?: string }, modelRequired = false): boolean {
  return !!provider.baseUrl.trim() && !!(provider.apiKey.trim() || localProxyRoute(provider)) &&
    (!modelRequired || !!provider.model?.trim());
}

function authorization(provider: Connection): Record<string, string> {
  const key = provider.apiKey.trim();
  return key ? { authorization: `Bearer ${key}` } : {};
}

async function requestCompatible(provider: Connection, path: string, init: RequestInit) {
  const endpoint = await providerEndpoint(provider);
  try {
    return await fetch(endpoint + path, init);
  } catch (error) {
    if (init.signal?.aborted) throw (init.signal.reason ?? error);
    if (localEndpoint(provider.baseUrl)) {
      throw new Error('无法访问本机网关。请用本机 ProductSpace 开发或预览服务打开页面，并确认模型网关已启动。');
    }
    throw error;
  }
}

async function compatibleError(response: Response, action: string, provider: Connection) {
  if (response.status === 401 || response.status === 403) {
    return new Error(`${action}失败（${response.status}），请检查 API Key 和模型访问权限。`);
  }
  if (response.status >= 500 && localProxyRoute(provider)) {
    return new Error(`${action}失败（${response.status}），请检查本机网关及其上游服务。`);
  }
  const text = await response.text().catch(() => '');
  const key = provider.apiKey.trim();
  return new Error(`${action}失败 ${response.status}: ${(key ? text.replaceAll(key, '[已隐藏]') : text).slice(0, 300)}`);
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

export interface ChatResult {
  message: ChatMessage;
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  streamed?: boolean;
}

/** 流式回调：正文增量 + 工具调用增量 */
export interface StreamHandlers {
  onDelta?: (text: string) => void;
}

export interface AiRequestOptions {
  provider: AiProvider;
  messages: ChatMessage[];
  tools?: unknown[];
  temperature?: number;
  signal?: AbortSignal;
}

/** 统一 Provider Adapter：OpenAI / OpenAI Compatible / DeepSeek / 通义 / 智谱 走同一协议 */
export async function chat(options: AiRequestOptions): Promise<ChatResult> {
  const { provider, messages, tools, temperature = 0.3, signal } = options;

  if (provider.kind === 'anthropic') return chatAnthropic({ ...options, temperature });

  const body: Record<string, unknown> = {
    model: provider.model,
    messages: messages.map((m) => {
      const base: Record<string, unknown> = { role: m.role, content: m.content ?? '' };
      if (m.tool_calls?.length) base.tool_calls = m.tool_calls;
      if (m.tool_call_id) base.tool_call_id = m.tool_call_id;
      return base;
    }),
    temperature
  };
  if (tools?.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  const res = await requestCompatible(provider, '/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...authorization(provider)
    },
    body: JSON.stringify(body),
    signal
  });

  if (!res.ok) throw await compatibleError(res, '模型调用', provider);

  const json = await res.json();
  const choice = json.choices?.[0];
  if (!choice) throw new Error('模型未返回内容');

  return {
    message: {
      role: 'assistant',
      content: choice.message?.content ?? '',
      tool_calls: choice.message?.tool_calls
    },
    usage: json.usage
  };
}

async function chatAnthropic(options: AiRequestOptions & { temperature?: number }): Promise<ChatResult> {
  const { provider, messages, tools, temperature = 0.3, signal } = options;
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const rest = messages
    .filter((m) => m.role !== 'system')
    .map((m) => {
      if (m.role === 'tool') {
        return { role: 'user', content: [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content ?? '' }] };
      }
      return { role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content ?? '' };
    });

  const body: Record<string, unknown> = {
    model: provider.model,
    max_tokens: 4096,
    temperature,
    system,
    messages: rest
  };
  if (tools?.length) {
    body.tools = (tools as any[]).map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters
    }));
  }

  const res = await fetch(`${provider.baseUrl.replace(/\/$/, '')}/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': provider.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify(body),
    signal
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Claude 调用失败 ${res.status}: ${text.slice(0, 300)}`);
  }

  const json = await res.json();
  const textParts = (json.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text);
  const toolUses = (json.content ?? []).filter((c: any) => c.type === 'tool_use');

  return {
    message: {
      role: 'assistant',
      content: textParts.join('\n'),
      tool_calls: toolUses.map((t: any) => ({
        id: t.id,
        type: 'function',
        function: { name: t.name, arguments: JSON.stringify(t.input ?? {}) }
      }))
    },
    usage: json.usage
      ? { prompt_tokens: json.usage.input_tokens, completion_tokens: json.usage.output_tokens, total_tokens: (json.usage.input_tokens ?? 0) + (json.usage.output_tokens ?? 0) }
      : undefined
  };
}

/** 获取 Provider 的可用模型列表（OpenAI / OpenAI 兼容协议 GET /models） */
export async function listModels(provider: Connection, signal?: AbortSignal): Promise<string[]> {
  if (provider.kind === 'anthropic') {
    // Anthropic 无公开 /models 列表接口，返回其已知模型族
    return ['claude-sonnet-4-5', 'claude-3-7-sonnet-latest', 'claude-3-5-sonnet-latest', 'claude-3-5-haiku-latest', 'claude-3-opus-latest', 'claude-3-haiku-latest'];
  }
  const res = await requestCompatible(provider, '/models', {
    method: 'GET',
    headers: authorization(provider),
    signal
  });
  if (!res.ok) throw await compatibleError(res, '获取模型列表', provider);
  const json = await res.json();
  const data = Array.isArray(json) ? json : json.data;
  if (!Array.isArray(data)) throw new Error('模型列表格式无法识别');
  return data
    .map((m: any) => m.id ?? m.name ?? (typeof m === 'string' ? m : null))
    .filter((x: unknown): x is string => typeof x === 'string' && x.length > 0)
    .sort((a: string, b: string) => a.localeCompare(b));
}

export async function testProvider(provider: AiProvider, signal?: AbortSignal): Promise<string> {
  const result = await chat({
    provider,
    messages: [
      { role: 'system', content: '你是一个连通性测试助手。' },
      { role: 'user', content: '只回复两个字符：OK' }
    ],
    temperature: 0,
    signal
  });
  return result.message.content ?? '';
}

export async function testModelCapabilities(provider: AiProvider) {
  const messages: ChatMessage[] = [{ role: 'user', content: 'Reply with OK.' }];
  const signal = AbortSignal.timeout(30_000);
  const results = await Promise.allSettled([
    provider.kind === 'anthropic' ? Promise.resolve(null) : listModels(provider, signal),
    testProvider(provider, signal),
    provider.kind === 'anthropic' ? Promise.resolve(null) : chatStream({ provider, messages, signal }, {}).then((reply) => {
      if (!reply.streamed) throw new Error('服务未返回流式响应');
      return true;
    }),
    chat({ provider, signal, messages: [{ role: 'user', content: 'Call the connection_check tool. Do not respond in text.' }],
      tools: [{ type: 'function', function: { name: 'connection_check', description: 'Check tool support', parameters: { type: 'object', properties: {} } } }]
    }).then((reply) => {
      if (!reply.message.tool_calls?.some((call) => call.function.name === 'connection_check')) {
        throw new Error('模型未返回工具调用');
      }
      return true;
    })
  ]);
  const labels = ['模型列表', '普通对话', '流式对话', '工具调用'];
  return results.map((result, index) => ({
    label: labels[index],
    status: result.status === 'rejected' ? 'error' as const : result.value === null ? 'skip' as const : 'ok' as const,
    detail: result.status === 'rejected' ? String(result.reason?.message ?? result.reason) :
      result.value === null ? '此协议使用非流式适配' : index === 0 ? `${(result.value as string[]).length} 个模型` : '通过'
  }));
}

/**
 * 流式对话（OpenAI 兼容 SSE）。
 * 好处：第一个字就显示，感知速度从「等整段」变成「立刻有反应」。
 * Anthropic 走非流式兜底，保证功能不缺。
 */
export async function chatStream(options: AiRequestOptions, handlers: StreamHandlers): Promise<ChatResult> {
  const { provider, messages, tools, temperature = 0.3, signal } = options;
  if (provider.kind === 'anthropic' || provider.capabilities?.streaming === false) {
    const out = await chat({ ...options, temperature });
    handlers.onDelta?.(out.message.content ?? '');
    return out;
  }

  const body: Record<string, unknown> = {
    model: provider.model,
    messages: messages.map((m) => {
      const base: Record<string, unknown> = { role: m.role, content: m.content ?? '' };
      if (m.tool_calls?.length) base.tool_calls = m.tool_calls;
      if (m.tool_call_id) base.tool_call_id = m.tool_call_id;
      return base;
    }),
    temperature,
    stream: true
  };
  if (tools?.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  const res = await requestCompatible(provider, '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authorization(provider) },
    body: JSON.stringify(body),
    signal
  });
  if (!res.ok) throw await compatibleError(res, '模型调用', provider);
  if (!res.body) throw new Error('模型未返回内容');

  if (res.headers.get('content-type')?.includes('application/json')) {
    const json = await res.json();
    const message = json.choices?.[0]?.message;
    if (!message) throw new Error('模型未返回内容');
    handlers.onDelta?.(message.content ?? '');
    return { message: { ...message, role: 'assistant' }, usage: json.usage, streamed: false };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  const toolCalls: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> = [];

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || !line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') continue;
      let json: any;
      try { json = JSON.parse(payload); } catch { continue; }
      const delta = json.choices?.[0]?.delta;
      if (!delta) continue;
      if (typeof delta.content === 'string' && delta.content) {
        content += delta.content;
        handlers.onDelta?.(delta.content);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = typeof tc.index === 'number' ? tc.index : toolCalls.length;
          if (!toolCalls[idx]) toolCalls[idx] = { id: tc.id ?? '', type: 'function', function: { name: '', arguments: '' } };
          if (tc.id) toolCalls[idx].id = tc.id;
          if (tc.function?.name) toolCalls[idx].function.name += tc.function.name;
          if (tc.function?.arguments) toolCalls[idx].function.arguments += tc.function.arguments;
        }
      }
    }
  }

  const message: ChatMessage = { role: 'assistant', content: content || null };
  const filled = toolCalls.filter((t) => t && t.function.name);
  if (!content && !filled.length) throw new Error('模型未返回可识别的流式内容');
  if (filled.length) message.tool_calls = filled;
  return { message, streamed: true };
}
