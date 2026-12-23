import { z } from 'zod';

// The only place that reads process.env (eslint.config.js enforces it).
// Every key here is listed in .env.example without a value (test/unit/config.test.ts).
export const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  CURSOR_SECRET: z.string().min(32, 'must be at least 32 characters'),
  // The folder of the shared dataset, relative to apps/api: data/ at the root of the repository.
  DATA_DIR: z.string().min(1).default('../../data'),
  // Postgres (docs/decisions/0001-database.md). Without it, the data is in memory only.
  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\/\S+$/, 'must be a postgres:// or postgresql:// URL')
    .optional(),
  // OpenRouter API key (server-side only, never exposed to browser).
  OPENROUTER_API_KEY: z.string().min(1).optional(),
  OPENROUTER_MODE: z.enum(['api', 'headless']).default('api'),
  OPENROUTER_BASE_URL: z.url().default('https://openrouter.ai/api/v1'),
  OPENROUTER_MODEL: z.string().min(1).default('deepseek/deepseek-v4.1-flash-1017'),
  // Optional OpenRouter routing and reasoning settings.
  OPENROUTER_PROVIDER: z.string().min(1).optional(),
  OPENROUTER_REASONING_EFFORT: z
    .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh'])
    .optional(),
  // The commit of the deploy. Render sets it on every deploy (docs/contract/version.md).
  RENDER_GIT_COMMIT: z
    .string()
    .regex(/^[0-9a-f]{40}$/, 'must be a 40-character lowercase commit hash')
    .optional(),
  // Where the SLO alert sends its email: through RESEND_API_KEY, else through the Gmail settings.
  ALERT_EMAIL_TO: z.email().optional(),
  // The spending cap of the model key in US dollars, as set on OpenRouter. The dashboard shows it.
  MODEL_SPEND_CAP_USD: z.coerce.number().positive().optional(),
  // Daily per-account quota for starting new plans to protect the model key.
  PLAN_DAILY_LIMIT: z.coerce.number().int().min(1).default(20),
  // Password recovery is enabled when all three settings are present.
  PASSWORD_RESET_PUBLIC_ORIGIN: z
    .url()
    .pipe(
      z.string().refine((value) => {
        const origin = new URL(value);
        const local = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
        return (
          (origin.protocol === 'https:' || (local && origin.protocol === 'http:')) &&
          !origin.username &&
          !origin.password &&
          origin.pathname === '/' &&
          !origin.search &&
          !origin.hash
        );
      }, 'must be an HTTPS origin (HTTP is allowed for localhost)'),
    )
    .optional(),
  RESEND_API_KEY: z.string().trim().min(1).optional(),
  PASSWORD_RESET_FROM: z.email().optional(),
  GMAIL_USER: z.email().optional(),
  GMAIL_APP_PASSWORD: z
    .string()
    .transform((value) => value.replaceAll(/\s/g, ''))
    .pipe(z.string().length(16, 'must be a 16-character Google App Password'))
    .optional(),
});

export type Config = z.infer<typeof envSchema>;

// npm run migrate needs the database only.
const migrateSchema = z.object({ DATABASE_URL: envSchema.shape.DATABASE_URL.unwrap() });

export type MigrateConfig = z.infer<typeof migrateSchema>;

// npm run eval:agent needs only the model settings, not CURSOR_SECRET or DATABASE_URL.
const evalSchema = z.object({
  OPENROUTER_API_KEY: envSchema.shape.OPENROUTER_API_KEY,
  OPENROUTER_MODE: envSchema.shape.OPENROUTER_MODE,
  OPENROUTER_BASE_URL: envSchema.shape.OPENROUTER_BASE_URL,
  OPENROUTER_MODEL: envSchema.shape.OPENROUTER_MODEL,
  OPENROUTER_PROVIDER: envSchema.shape.OPENROUTER_PROVIDER,
  OPENROUTER_REASONING_EFFORT: envSchema.shape.OPENROUTER_REASONING_EFFORT,
});

export type EvalConfig = z.infer<typeof evalSchema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const config = parseEnv(envSchema, env);
  if (config.GMAIL_USER !== undefined || config.GMAIL_APP_PASSWORD !== undefined) {
    if (
      config.GMAIL_USER === undefined ||
      config.GMAIL_APP_PASSWORD === undefined ||
      config.PASSWORD_RESET_PUBLIC_ORIGIN === undefined
    ) {
      throw new Error(
        'Configure PASSWORD_RESET_PUBLIC_ORIGIN, GMAIL_USER and GMAIL_APP_PASSWORD together.',
      );
    }
    return config;
  }
  const mail = [
    config.PASSWORD_RESET_PUBLIC_ORIGIN,
    config.RESEND_API_KEY,
    config.PASSWORD_RESET_FROM,
  ];
  if (mail.some((value) => value !== undefined) && mail.includes(undefined)) {
    throw new Error(
      'Configure PASSWORD_RESET_PUBLIC_ORIGIN, RESEND_API_KEY and PASSWORD_RESET_FROM together.',
    );
  }
  return config;
}

export function loadMigrateConfig(
  env: Record<string, string | undefined> = process.env,
): MigrateConfig {
  return parseEnv(migrateSchema, env);
}

export function loadEvalConfig(env: Record<string, string | undefined> = process.env): EvalConfig {
  return parseEnv(evalSchema, env);
}

function parseEnv<Schema extends z.ZodObject>(
  schema: Schema,
  env: Record<string, string | undefined>,
): z.output<Schema> {
  // An empty value in .env means "not set", so the default applies.
  const present = Object.fromEntries(
    Object.keys(schema.shape).map((key) => [key, env[key] === '' ? undefined : env[key]]),
  );
  const result = schema.safeParse(present);
  if (!result.success) {
    // Name the variables, never print their values.
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(`Invalid configuration. Fix .env:\n  ${problems.join('\n  ')}`);
  }
  return result.data;
}
