export const executorFixtureOrg = "org_synthetic";
export const executorFixtureTailnet = ["synthetic", "ts", "net"].join(".");
export const executorFixtureDashboard = `https://executor.${executorFixtureTailnet}`;
export const executorFixtureTime = "2027-01-01T12:00:00.000Z";
export const executorFixtureTimeMs = 1_798_804_800_000;
export const executorFixtureToken = "synthetic-readback-token";
export const executorFixtureEmail = "synthetic-account@example.invalid";
export const executorFixtureSecret = "synthetic-provider-secret";
export const executorFixtureError = "synthetic provider rejected a request";
export const executorFixtureAccount = "account_synthetic";

const rows = [
  { app: "fixture-installed", state: "installed" },
  { app: "fixture-linked", state: "account_linked" },
  { app: "fixture-expired", state: "expired" },
  { app: "fixture-unknown", state: "health_unknown" },
  { app: "fixture-stale", state: "stale" },
] as const;

const apps = rows.map(({ app }) => ({
  id: `app_${app}`,
  name: executorFixtureEmail,
  slug: app,
}));
export const executorFixtureUpstream = {
  apps,
  context: {
    organization: executorFixtureOrg,
    role: "owner",
    slug: "personal-fixture",
  },
  inventory: {
    accounts: [
      {
        health: {
          apps: [
            {
              app: "app_fixture-linked",
              check: { current: true, status: "healthy" },
            },
            {
              app: "app_fixture-expired",
              check: {
                current: true,
                message: executorFixtureError,
                status: "credentials_rejected",
              },
            },
            {
              app: "app_fixture-stale",
              check: { current: false, status: "healthy" },
            },
          ],
          info: { email: executorFixtureEmail, secret: executorFixtureSecret },
        },
        id: executorFixtureAccount,
        label: executorFixtureEmail,
        token: executorFixtureToken,
      },
    ],
    appLinks: [
      {
        account: executorFixtureAccount,
        app: "app_fixture-expired",
        provider: executorFixtureSecret,
      },
    ],
    apps,
    links: ["linked", "unknown", "stale"].map((state) => ({
      account: executorFixtureAccount,
      app: `app_fixture-${state}`,
    })),
  },
};

export const executorFixtureHealth = {
  enabled: true,
  integrations: rows.map(({ app, state }) => ({
    app,
    reconnectUrl: `${executorFixtureDashboard}/org/personal-fixture/apps/app_${app}?view=accounts`,
    state,
  })),
  lastSuccessfulCheckAt: executorFixtureTime,
  state: "ready",
} as const;
