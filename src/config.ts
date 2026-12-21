const env = process.env;
const list = (v: string | undefined) => (v ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

export const config = {
  port: Number(env.PORT ?? 3000),
  /** Public address of this app, used for the Google redirect URL and install commands. */
  baseUrl: (env.BASE_URL ?? 'http://localhost:3000').replace(/\/$/, ''),
  dbPath: env.DB_PATH ?? './data/ide-hub.db',
  sessionSecret: env.SESSION_SECRET ?? '',
  google: {
    clientId: env.GOOGLE_CLIENT_ID ?? '',
    clientSecret: env.GOOGLE_CLIENT_SECRET ?? '',
  },
  /** Only Google accounts of these domains may sign in, e.g. "naic.az". */
  allowedDomains: list(env.ALLOWED_DOMAINS ?? 'naic.az'),
  /** These people can create teams and edit every team's context. */
  adminEmails: list(env.ADMIN_EMAILS),
  /** e.g. https://az-naic.atlassian.net — for links from a task to its Jira issue. */
  jiraBaseUrl: (env.JIRA_BASE_URL ?? '').replace(/\/$/, ''),
  /** Where "Back to hub" points. */
  hubUrl: env.HUB_URL ?? 'https://hub.naic.az',
  /** Git URL of the repository that holds the Claude Code plugin marketplace (the plugin/ folder). */
  pluginMarketplace: env.PLUGIN_MARKETPLACE ?? 'https://gitlab.naic.az/platform/ide-hub-plugin.git',
};

// Sign-in is Google only, so the app refuses to start without its settings (put them in .env).
if (config.sessionSecret.length < 32) {
  throw new Error('SESSION_SECRET must be set in .env (at least 32 characters: openssl rand -hex 32)');
}
if (!config.google.clientId || !config.google.clientSecret) {
  throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set in .env (see README: Google girişi)');
}
if (config.allowedDomains.length === 0) throw new Error('ALLOWED_DOMAINS must name at least one domain');

export const isAdmin = (email: string) => config.adminEmails.includes(email.toLowerCase());
