import { currentLang, currentLanguageName } from '../shared/i18n';
import type { Settings } from '../shared/types';

export interface SummaryRequest {
  text: string;
  title: string;
  /** Called with partial text as it streams in. */
  onChunk?: (partial: string) => void;
  signal?: AbortSignal;
}

export interface SummaryResult {
  markdown: string;
  provider: string;
}

export interface AiProvider {
  id: string;
  labelKey: string;
  available(settings: Settings): Promise<boolean>;
  summarize(req: SummaryRequest, settings: Settings): Promise<SummaryResult>;
}

export const SUMMARY_PROMPT = `You are summarising a PDF document for a busy reader.
Write in Markdown with these sections:
## Overview
2–3 sentences on what the document is and its purpose.
## Key points
5–8 concise bullet points with the most important facts, figures, decisions or arguments.
## Action items / deadlines
Bullets for any tasks, requests, dates or deadlines (write "None found" if there are none).

Be factual and do not invent information that is not in the text.`;

/** System prompt including the output language (keeps the section headings in that language too). */
export function summaryPrompt(): string {
  return `${SUMMARY_PROMPT}\nWrite the entire summary, including the section headings, in ${currentLanguageName()}.`;
}

// ---------- Built-in browser AI (Edge/Chrome) ----------

type Availability = 'unavailable' | 'downloadable' | 'downloading' | 'available' | 'readily' | 'after-download' | 'no';

interface SummarizerLike {
  summarize(text: string, opts?: { context?: string; signal?: AbortSignal }): Promise<string>;
  summarizeStreaming?(text: string, opts?: { context?: string; signal?: AbortSignal }): AsyncIterable<string>;
  destroy?(): void;
}
interface LanguageModelLike {
  prompt(text: string, opts?: { signal?: AbortSignal }): Promise<string>;
  promptStreaming?(text: string, opts?: { signal?: AbortSignal }): AsyncIterable<string>;
  destroy?(): void;
}
interface SummarizerStatic {
  availability?(opts?: unknown): Promise<Availability>;
  create(opts?: unknown): Promise<SummarizerLike>;
}
interface LanguageModelStatic {
  availability?(opts?: unknown): Promise<Availability>;
  create(opts?: unknown): Promise<LanguageModelLike>;
}

function builtinApis(): { summarizer?: SummarizerStatic; languageModel?: LanguageModelStatic } {
  const g = globalThis as unknown as Record<string, unknown> & { ai?: Record<string, unknown> };
  return {
    summarizer: (g['Summarizer'] as SummarizerStatic | undefined) ?? (g.ai?.['summarizer'] as SummarizerStatic | undefined),
    languageModel: (g['LanguageModel'] as LanguageModelStatic | undefined) ?? (g.ai?.['languageModel'] as LanguageModelStatic | undefined),
  };
}

async function isUsable(api: { availability?(opts?: unknown): Promise<Availability> } | undefined, opts?: unknown): Promise<boolean> {
  if (!api) return false;
  try {
    const a = api.availability ? await api.availability(opts) : 'available';
    return a === 'available' || a === 'readily' || a === 'downloadable' || a === 'after-download' || a === 'downloading';
  } catch {
    return false;
  }
}

/** Collects a streamed response, handling both delta- and snapshot-style chunks. */
async function collectStream(stream: AsyncIterable<string>, onChunk?: (p: string) => void): Promise<string> {
  let acc = '';
  for await (const chunk of stream) {
    // Older Chrome builds yield the full text so far; newer ones yield deltas.
    acc = chunk.startsWith(acc) && chunk.length >= acc.length ? chunk : acc + chunk;
    onChunk?.(acc);
  }
  return acc;
}

const SUMMARIZER_OPTS = { type: 'key-points', format: 'markdown', length: 'long', sharedContext: 'A PDF document opened in a browser PDF viewer.' };

export const builtinProvider: AiProvider = {
  id: 'builtin',
  labelKey: 'aiBuiltinLabel',
  async available() {
    const { summarizer, languageModel } = builtinApis();
    return (await isUsable(summarizer, SUMMARIZER_OPTS)) || (await isUsable(languageModel));
  },
  async summarize({ text, title, onChunk, signal }) {
    const { summarizer, languageModel } = builtinApis();
    if (await isUsable(languageModel)) {
      const session = await languageModel!.create({
        initialPrompts: [{ role: 'system', content: summaryPrompt() }],
        expectedInputs: [{ type: 'text', languages: [currentLang()] }],
        expectedOutputs: [{ type: 'text', languages: [currentLang()] }],
      });
      try {
        const input = `Document title: ${title}\n\n${text}`;
        const md = session.promptStreaming
          ? await collectStream(session.promptStreaming(input, { signal }), onChunk)
          : await session.prompt(input, { signal });
        return { markdown: md, provider: 'Browser built-in AI (Prompt API)' };
      } finally {
        session.destroy?.();
      }
    }
    if (await isUsable(summarizer, SUMMARIZER_OPTS)) {
      const s = await summarizer!.create({ ...SUMMARIZER_OPTS, outputLanguage: currentLang() });
      try {
        const md = s.summarizeStreaming
          ? await collectStream(s.summarizeStreaming(text, { context: `Document title: ${title}`, signal }), onChunk)
          : await s.summarize(text, { context: `Document title: ${title}`, signal });
        return { markdown: md, provider: 'Browser built-in AI (Summarizer API)' };
      } finally {
        s.destroy?.();
      }
    }
    throw new Error('Built-in AI is not available in this browser.');
  },
};

// ---------- OpenAI-compatible endpoint ----------

export const customProvider: AiProvider = {
  id: 'custom',
  labelKey: 'aiCustomLabel',
  async available(settings) {
    return Boolean(settings.aiEndpoint && settings.aiModel);
  },
  async summarize({ text, title, onChunk, signal }, settings) {
    const base = settings.aiEndpoint.replace(/\/+$/, '');
    const url = /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (settings.aiApiKey) {
      headers['Authorization'] = `Bearer ${settings.aiApiKey}`;
      headers['api-key'] = settings.aiApiKey; // Azure OpenAI
    }
    const res = await fetch(url, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: settings.aiModel,
        stream: true,
        temperature: 0.2,
        messages: [
          { role: 'system', content: summaryPrompt() },
          { role: 'user', content: `Document title: ${title}\n\n${text}` },
        ],
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`AI request failed (${res.status}): ${body.slice(0, 300) || res.statusText}`);
    }
    const ct = res.headers.get('content-type') ?? '';
    if (!ct.includes('text/event-stream') || !res.body) {
      const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      return { markdown: json.choices?.[0]?.message?.content ?? '', provider: `${settings.aiModel} @ ${new URL(url).host}` };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let acc = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') break;
        try {
          const json = JSON.parse(data) as { choices?: Array<{ delta?: { content?: string } }> };
          const delta = json.choices?.[0]?.delta?.content ?? '';
          if (delta) {
            acc += delta;
            onChunk?.(acc);
          }
        } catch {
          /* ignore partial lines */
        }
      }
    }
    return { markdown: acc, provider: `${settings.aiModel} @ ${new URL(url).host}` };
  },
};

/** Picks the provider according to settings; 'auto' prefers built-in and falls back to custom. */
export async function pickProvider(settings: Settings): Promise<AiProvider | null> {
  if (settings.aiProvider === 'builtin') return (await builtinProvider.available(settings)) ? builtinProvider : null;
  if (settings.aiProvider === 'custom') return (await customProvider.available(settings)) ? customProvider : null;
  if (await builtinProvider.available(settings)) return builtinProvider;
  if (await customProvider.available(settings)) return customProvider;
  return null;
}
