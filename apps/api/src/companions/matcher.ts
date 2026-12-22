import { z } from 'zod';
import type { Telemetry } from '../ops/telemetry.js';
import type { Interest } from '../places/catalog.js';
import { compareCodePoints } from '../places/text.js';
import type { ModelClient } from '../plans/model-client.js';
import type { CompanionCandidate } from './repository.js';

const MAX_MODEL_CANDIDATES = 20;
const MODEL_TIMEOUT_MS = 15_000;

const INTEREST_LABELS: Readonly<Record<Interest, string>> = {
  history: 'Lịch sử',
  culture: 'Văn hóa',
  art: 'Nghệ thuật',
  architecture: 'Kiến trúc',
  religion: 'Tâm linh',
  nature: 'Thiên nhiên',
  photography: 'Chụp ảnh',
  food: 'Ẩm thực',
  street_food: 'Ẩm thực đường phố',
  cafe: 'Cà phê',
  nightlife: 'Về đêm',
  shopping: 'Mua sắm',
  entertainment: 'Giải trí',
  local_life: 'Đời sống địa phương',
  family: 'Gia đình',
  music: 'Âm nhạc',
  view: 'Ngắm cảnh',
};

export type MatchSource = 'ai' | 'fallback';

export interface ScoredCompanion extends CompanionCandidate {
  matchScore: number;
  matchReason: string;
  matchSource: MatchSource;
}

const SYSTEM_PROMPT = [
  'You score travel companion compatibility in Ho Chi Minh City using interests only.',
  'Input JSON has "travelerInterests" (string[]) and "candidates" (array of { "index": number, "interests": string[] }).',
  'Return ONLY a JSON object with this exact shape:',
  '{"scores":[{"index":0,"score":85,"reason":"..."}]}',
  'Rules:',
  '- Include one entry per candidate index.',
  '- "score" must be an integer from 0 to 100.',
  '- "reason" must be a short Vietnamese sentence (10 to 160 characters) based ONLY on the interests.',
  '- Never invent names, emails, or personal details.',
].join('\n');

function buildFallback(
  callerInterests: readonly Interest[],
  candidate: CompanionCandidate,
): ScoredCompanion {
  const callerSet = new Set<Interest>(callerInterests);
  const shared = candidate.interests.filter((interest) => callerSet.has(interest));
  const unionSize = new Set<Interest>([...callerInterests, ...candidate.interests]).size;

  let matchScore: number;
  let matchReason: string;
  if (unionSize === 0) {
    matchScore = 50;
    matchReason = 'Cả hai đều chưa cập nhật sở thích để so sánh.';
  } else if (shared.length === 0) {
    matchScore = 20;
    matchReason = 'Sở thích khác biệt, phù hợp để khám phá trải nghiệm mới.';
  } else {
    matchScore = Math.round(30 + (shared.length / unionSize) * 70);
    const labels = shared.slice(0, 3).map((interest) => INTEREST_LABELS[interest]);
    matchReason = `Cùng quan tâm: ${labels.join(', ')}.`;
  }

  return {
    ...candidate,
    matchScore,
    matchReason,
    matchSource: 'fallback',
  };
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const text = fenced === null ? trimmed : (fenced[1] ?? '');
  return JSON.parse(text);
}

export async function scoreCompanions(
  callerInterests: readonly Interest[],
  candidates: readonly CompanionCandidate[],
  deps: { modelClient: ModelClient | null; telemetry?: Telemetry },
): Promise<ScoredCompanion[]> {
  if (candidates.length === 0) return [];

  const fallbacks = candidates
    .map((candidate) => buildFallback(callerInterests, candidate))
    .sort((a, b) => b.matchScore - a.matchScore || compareCodePoints(a.userId, b.userId));

  if (deps.modelClient === null) {
    deps.telemetry?.log('info', 'companion.match', 'Scored companions with fallback.', {
      attrs: { candidateCount: candidates.length, usedModel: false },
    });
    return sortResults(fallbacks);
  }

  const batch = fallbacks.slice(0, MAX_MODEL_CANDIDATES);
  const rest = fallbacks.slice(MAX_MODEL_CANDIDATES);
  const schema = z.object({
    scores: z.array(
      z.object({
        index: z
          .number()
          .int()
          .min(0)
          .max(batch.length - 1),
        score: z.number().int().min(0).max(100),
        reason: z.string().trim().min(1).max(200),
      }),
    ),
  });

  // Privacy rule (CLAUDE.md, Never): send ONLY interests and opaque indexes, never name, email or id.
  const payload = {
    travelerInterests: [...callerInterests],
    candidates: batch.map((candidate, index) => ({
      index,
      interests: [...candidate.interests],
    })),
  };

  try {
    const response = await deps.modelClient.generate({
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(payload) },
      ],
      temperature: 0.2,
      maxTokens: 1024,
      timeoutMs: MODEL_TIMEOUT_MS,
    });

    const parsed = schema.safeParse(extractJsonObject(response.content ?? ''));
    if (!parsed.success) {
      deps.telemetry?.log(
        'warn',
        'companion.match',
        'Model returned invalid companion score JSON; used fallback.',
        { attrs: { candidateCount: candidates.length, usedModel: false } },
      );
      return sortResults(fallbacks);
    }

    const byIndex = new Map<number, { score: number; reason: string }>();
    for (const item of parsed.data.scores) {
      if (!byIndex.has(item.index)) {
        byIndex.set(item.index, { score: item.score, reason: item.reason });
      }
    }

    const scoredBatch = batch.map((item, index) => {
      const ai = byIndex.get(index);
      if (ai === undefined) return item;
      return {
        ...item,
        matchScore: ai.score,
        matchReason: ai.reason,
        matchSource: 'ai' as const,
      };
    });

    deps.telemetry?.log('info', 'companion.match', 'Scored companions with AI model.', {
      attrs: {
        candidateCount: candidates.length,
        aiScoredCount: byIndex.size,
        usedModel: true,
      },
    });
    return sortResults([...scoredBatch, ...rest]);
  } catch {
    deps.telemetry?.log(
      'warn',
      'companion.match',
      'Companion scoring model call failed; used fallback.',
      { attrs: { candidateCount: candidates.length, usedModel: false } },
    );
    return sortResults(fallbacks);
  }
}

function sortResults(items: ScoredCompanion[]): ScoredCompanion[] {
  return [...items].sort(
    (a, b) => b.matchScore - a.matchScore || compareCodePoints(a.displayName, b.displayName),
  );
}
