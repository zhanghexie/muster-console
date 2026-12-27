import { isReasoningEffort } from './providerModelCatalog';
import { LLM_API_PROTOCOLS } from './types';

// Vertex is available through a catalog route, not as a manual protocol.
export function supportsModelRequestFields(api: string): boolean {
  return api === 'google-vertex' || (LLM_API_PROTOCOLS as readonly string[]).includes(api);
}

export type RequestFields = Record<string, unknown>;
export type ThinkingFields = Record<string, RequestFields>;

const reserved = new Set([
  'model', 'stream', 'messages', 'input', 'inputs', 'contents', 'system', 'systeminstruction',
  'prompt', 'instructions', 'tools', 'toolconfig', 'toolchoice', 'functions', 'functioncall',
  'previousresponseid', 'conversation', 'conversationid', 'cachedcontent'
]);
const credentials = new Set(['headers', 'authorization', 'apikey', 'xapikey', 'xgoogapikey', 'accesstoken', 'password', 'baseurl']);
const unsafe = new Set(['__proto__', 'prototype', 'constructor']);

function object(value: unknown): value is RequestFields {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

// Treat user fields as JSON data only. Message construction, tools, credentials and
// transport belong to the host, including when a model is edited through host.llm.
function fieldIssue(value: unknown, depth: number): 'invalid' | 'reserved' | undefined {
  if (depth > 24) return 'invalid';
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    for (const item of value) {
      const issue = fieldIssue(item, depth + 1);
      if (issue) return issue;
    }
    return;
  }
  if (!object(value)) return 'invalid';
  for (const [key, item] of Object.entries(value)) {
    const normalized = key.toLowerCase().replace(/[-_]/g, '');
    if (unsafe.has(key) || credentials.has(normalized) || (!depth && reserved.has(normalized))) return 'reserved';
    const issue = fieldIssue(item, depth + 1);
    if (issue) return issue;
  }
}

export function requestFieldsIssue(value: unknown, byEffort = false) {
  if (!object(value)) return 'invalid';
  if (byEffort) {
    const levels = Object.entries(value);
    if (!levels.length || levels.length > 32) return 'levels';
    for (const [key, fields] of levels) {
      if (!isReasoningEffort(key) || unsafe.has(key) || !object(fields)) return 'levels';
      const issue = fieldIssue(fields, 0);
      if (issue) return issue;
    }
  } else {
    const issue = fieldIssue(value, 0);
    if (issue) return issue;
  }
  if (JSON.stringify(value).length > 32768) return 'size';
}

export function isRequestFields(value: unknown): value is RequestFields {
  return requestFieldsIssue(value) === undefined;
}

export function isThinkingFields(value: unknown): value is ThinkingFields {
  return requestFieldsIssue(value, true) === undefined;
}

/** JSON Merge Patch on the serialized body. Preserve unrelated SDK-generated fields. */
export function mergeRequestFields(body: RequestFields, ...patches: (RequestFields | undefined)[]): RequestFields {
  const result = { ...body };
  for (const patch of patches) {
    if (!patch) continue;
    for (const [key, value] of Object.entries(patch)) {
      if (unsafe.has(key)) throw new Error('Invalid request field');
      if (value === null) delete result[key];
      else if (object(value)) {
        const current = result[key];
        result[key] = mergeRequestFields(object(current) ? current : {}, value);
      } else result[key] = value;
    }
  }
  return result;
}
