import { z } from 'zod';
import type { AccountRepository } from '../auth/accounts.js';
import type { MenuItem } from '../data/dataset.js';
import type { GroupRepository } from '../groups/repository.js';
import type { Interest } from '../places/catalog.js';
import type { PlaceRepository } from '../places/repository.js';
import { compareCodePoints } from '../places/text.js';
import { travelerProfile } from '../users/profile.js';
import type { UserPlaceRepository } from '../users/user-places.js';
import type { PlanCatalog } from './catalog.js';
import type { Forecast } from './forecast.js';
import type { ModelToolDefinition } from './model-client.js';
import type { SpendingLimits } from './spending.js';

// The seven JSON tools are the only way a model touches data (issue #12).
// Every argument is validated with zod, and user/group identity always comes from the session.

export const TOOL_NAMES = [
  'get_profile',
  'search_places',
  'get_menu',
  'get_travel_time',
  'get_weather',
  'compute_cost',
  'validate_plan',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export type ToolErrorCode =
  | 'unknown_tool'
  | 'invalid_arguments'
  | 'forbidden_argument'
  | 'forbidden'
  | 'not_found'
  | 'invalid_references'
  | 'unavailable';

export interface ToolValidationIssue {
  path: string;
  message: string;
}

export interface ToolError {
  code: ToolErrorCode;
  message: string;
  issues?: readonly ToolValidationIssue[];
}

export type ToolResult<T = unknown> = { ok: true; data: T } | { ok: false; error: ToolError };

export interface ToolLogEntry {
  tool: string;
  arguments: unknown;
  ok: boolean;
  summary: string;
  startedAt: string;
  durationMs: number;
}

export interface ToolContext {
  /** Always from the authenticated session, never from model arguments. */
  userId: string;
  /** Always from the session's trip/group, or null for a solo plan. */
  groupId: string | null;
  /** Always built by the backend from the session and group. */
  spending: SpendingLimits;
  /** Optional log array where each invocation is recorded. */
  toolLog?: ToolLogEntry[];
  /** Optional callback invoked after each tool call is logged. */
  onToolCall?: (entry: ToolLogEntry) => void;
}

export interface ToolDeps {
  accounts: AccountRepository;
  userPlaces: UserPlaceRepository;
  groups: GroupRepository;
  places: PlaceRepository;
  catalog: PlanCatalog;
  menuOf: (placeId: string) => readonly MenuItem[];
  forecast?: Forecast | null;
  now?: () => Date;
}

const FORBIDDEN_IDENTITY_KEYS = new Set([
  'userId',
  'user_id',
  'memberId',
  'member_id',
  'groupId',
  'group_id',
]);

const getProfileInputSchema = z.object({}).strict();

interface ToolSpec<Schema extends z.ZodType> {
  definition: ModelToolDefinition;
  schema: Schema;
  run: (args: z.output<Schema>, context: ToolContext, deps: ToolDeps) => Promise<ToolResult>;
  summarize: (result: ToolResult) => string;
}

function makeTool<Schema extends z.ZodType>(spec: ToolSpec<Schema>): ToolSpec<z.ZodType> {
  return {
    definition: spec.definition,
    schema: spec.schema,
    run: (args, context, deps) => spec.run(args as z.output<Schema>, context, deps),
    summarize: spec.summarize,
  };
}

const getProfileSpec = makeTool({
  definition: {
    name: 'get_profile',
    description:
      'Get interests and visited place IDs for the session user or all members of the session group. Never returns names or emails.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  schema: getProfileInputSchema,
  run: async (_args, context, deps) => {
    if (context.groupId !== null) {
      const memberIds = await deps.groups.memberIds(context.groupId);
      if (!memberIds?.includes(context.userId)) {
        return {
          ok: false,
          error: {
            code: 'forbidden',
            message: 'The session user is not a member of the session group.',
          },
        };
      }

      const members: {
        memberId: string;
        interests: readonly Interest[];
        visitedPlaceIds: readonly string[];
      }[] = [];
      const interestSet = new Set<Interest>();
      const visitedSet = new Set<string>();

      for (const memberId of memberIds) {
        const profile = await travelerProfile(memberId, {
          accounts: deps.accounts,
          userPlaces: deps.userPlaces,
        });
        if (profile === null) continue;
        members.push({
          memberId,
          interests: profile.interests,
          visitedPlaceIds: profile.visitedPlaceIds,
        });
        for (const interest of profile.interests) interestSet.add(interest);
        for (const placeId of profile.visitedPlaceIds) visitedSet.add(placeId);
      }

      return {
        ok: true,
        data: {
          mode: 'group' as const,
          members,
          combinedInterests: [...interestSet].sort(compareCodePoints),
          visitedPlaceIds: [...visitedSet].sort(compareCodePoints),
        },
      };
    }

    const profile = await travelerProfile(context.userId, {
      accounts: deps.accounts,
      userPlaces: deps.userPlaces,
    });
    if (profile === null) {
      return {
        ok: false,
        error: {
          code: 'not_found',
          message: 'The session user profile was not found.',
        },
      };
    }

    return {
      ok: true,
      data: {
        mode: 'solo' as const,
        members: [
          {
            memberId: context.userId,
            interests: profile.interests,
            visitedPlaceIds: profile.visitedPlaceIds,
          },
        ],
        combinedInterests: profile.interests,
        visitedPlaceIds: profile.visitedPlaceIds,
      },
    };
  },
  summarize: (result) => {
    if (!result.ok) return `error: ${result.error.code}`;
    const data = result.data as { mode: string; members: unknown[] };
    return `${data.mode} profile (${data.members.length} members)`;
  },
});

const TOOL_REGISTRY = new Map<string, ToolSpec<z.ZodType>>([['get_profile', getProfileSpec]]);

export const PLAN_TOOL_DEFINITIONS: readonly ModelToolDefinition[] = [
  ...TOOL_REGISTRY.values(),
].map((spec) => spec.definition);

function parseRawArguments(
  rawArgs: string | Record<string, unknown>,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: ToolError } {
  let parsed: unknown = rawArgs;
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim();
    if (trimmed === '') {
      parsed = {};
    } else {
      try {
        parsed = JSON.parse(trimmed) as unknown;
      } catch {
        return {
          ok: false,
          error: {
            code: 'invalid_arguments',
            message: 'Arguments must be valid JSON.',
          },
        };
      }
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      error: {
        code: 'invalid_arguments',
        message: 'Arguments must be a JSON object.',
      },
    };
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

function findForbiddenIdentityKeys(args: Record<string, unknown>): string[] {
  return Object.keys(args).filter((key) => FORBIDDEN_IDENTITY_KEYS.has(key));
}

function recordToolLog(
  context: ToolContext,
  tool: string,
  args: unknown,
  ok: boolean,
  summary: string,
  startedAt: Date,
  finishedAt: Date,
): void {
  const entry: ToolLogEntry = {
    tool,
    arguments: args,
    ok,
    summary,
    startedAt: startedAt.toISOString(),
    durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
  };
  context.toolLog?.push(entry);
  context.onToolCall?.(entry);
}

/**
 * Executes one of the planning tools with strict zod validation and session-bound identity.
 * Never throws on bad model input: returns a structured `ToolResult` instead.
 */
export async function executePlanTool(
  toolName: string,
  rawArgs: string | Record<string, unknown>,
  context: ToolContext,
  deps: ToolDeps,
): Promise<ToolResult> {
  const now = deps.now ?? (() => new Date());
  const startedAt = now();

  const finish = (result: ToolResult, loggedArgs: unknown, summary: string): ToolResult => {
    recordToolLog(context, toolName, loggedArgs, result.ok, summary, startedAt, now());
    return result;
  };

  const spec = TOOL_REGISTRY.get(toolName);
  if (spec === undefined) {
    const result: ToolResult = {
      ok: false,
      error: {
        code: 'unknown_tool',
        message: `Unknown tool "${toolName}".`,
      },
    };
    return finish(result, rawArgs, `error: unknown_tool (${toolName})`);
  }

  const parsedRaw = parseRawArguments(rawArgs);
  if (!parsedRaw.ok) {
    const result: ToolResult = { ok: false, error: parsedRaw.error };
    return finish(result, rawArgs, `error: ${parsedRaw.error.code}`);
  }

  const forbiddenKeys = findForbiddenIdentityKeys(parsedRaw.value);
  if (forbiddenKeys.length > 0) {
    const result: ToolResult = {
      ok: false,
      error: {
        code: 'forbidden_argument',
        message: `Arguments ${forbiddenKeys.join(', ')} are not allowed; user and group identity are taken from the session.`,
        issues: forbiddenKeys.map((key) => ({
          path: key,
          message: 'forbidden session identity argument',
        })),
      },
    };
    return finish(
      result,
      parsedRaw.value,
      `error: forbidden_argument (${forbiddenKeys.join(', ')})`,
    );
  }

  const validated = spec.schema.safeParse(parsedRaw.value);
  if (!validated.success) {
    const issues: ToolValidationIssue[] = validated.error.issues.map((issue) => ({
      path: issue.path.length === 0 ? 'arguments' : issue.path.join('.'),
      message: issue.message,
    }));
    const result: ToolResult = {
      ok: false,
      error: {
        code: 'invalid_arguments',
        message: 'Tool arguments failed validation.',
        issues,
      },
    };
    return finish(result, parsedRaw.value, `error: invalid_arguments (${issues.length} issues)`);
  }

  const result = await spec.run(validated.data, context, deps);
  return finish(result, validated.data, spec.summarize(result));
}
