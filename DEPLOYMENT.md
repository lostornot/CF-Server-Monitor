# Fork deployment

GitHub Actions runs the locked dependency install, complete test suite and
frontend build before deploying the production Worker. The root wrangler.toml
is for local development only. The deploy workflow creates a temporary JSON
config from Actions secrets. Keep credentials and node inventory out of Git.

- The Worker uses its existing Cloudflare custom domain. Manage the domain and
  Access policies separately. Keep workers.dev and preview URLs disabled.
- Set CORS_ALLOWED_ORIGINS to the current panel origin. Check the Access
  challenge and agent reporting after changing the domain.
- D1 stores server settings and the selected theme. The external theme and
  region collector have independent release cycles. Use an immutable theme
  commit. If GitHub Raw fails, the proxy can read the same commit via the
  GitHub Contents API.
- After a release, verify the active version, D1 and Durable Object bindings,
  both cron schedules, theme assets and advancing report timestamps.
  Roll back to the preceding Worker version if checks fail. Domain, Access
  policies and D1 data must be checked separately.
