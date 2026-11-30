import { z } from 'zod';

const EnvSchema = z.object({
  APP_PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  ADMIN_PASSWORD: z
    .string()
    .min(1, 'ADMIN_PASSWORD is required (set it in .env)'),
  DATA_DIR: z.string().min(1).default('./data'),
  /**
   * Built SPA directory. Resolved from the process cwd, which is `backend/`
   * for both `npm run dev` and `node dist/index.js`, so the default points at
   * the repository's `web/dist`. Can be absolute (e.g. `/app/web/dist` in a
   * container).
   */
  WEB_DIST_DIR: z.string().min(1).default('../web/dist'),
  TMDB_API_KEY: z.string().optional(),
  TMDB_API_BASE_URL: z.string().url().default('https://api.themoviedb.org/3'),
  SUBTITLE_LANGUAGES: z.string().default('es'),
  JELLYFIN_URL: z.string().url().default('http://jellyfin:8096'),
  JELLYFIN_API_KEY: z.string().optional(),
  QBITTORRENT_URL: z.string().url().default('http://gluetun:8080'),
  QBITTORRENT_USERNAME: z.string().default('admin'),
  QBITTORRENT_PASSWORD: z.string().optional(),
  PROWLARR_URL: z.string().url().default('http://prowlarr:9696'),
  PROWLARR_API_KEY: z.string().optional(),
});

export type Config = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  return parsed.data;
}
