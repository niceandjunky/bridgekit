# 05: Environment Validation for Per-System Vars

**What to build:**

Enhance environment validation to support per-system configuration (database type, connection string, polling interval). Fail fast at startup if required vars are missing for enabled systems.

**Blocked by:** 04 (needs registry to know which systems are enabled)

**Status:** ready-for-agent

- [ ] Extend `src/env.ts` to validate per-system environment variables (APP_DB_TYPE, APP_DB_CONNECTION, HR_DB_TYPE, HR_DB_CONNECTION, HR_POLL_INTERVAL_MINUTES, etc.)
- [ ] Implement `getRequiredEnvVars(type: 'sqlite' | 'postgres' | 'mysql' | 'mariadb')` function that returns required env var names for each database type
  - sqlite: DB_CONNECTION (path)
  - postgres: DB_CONNECTION, optional DB_SSL, optional DB_SSL_CA_PATH
  - mysql/mariadb: DB_CONNECTION, optional DB_SSL, optional DB_SSL_CA_PATH
- [ ] For each enabled system in registry (from #4), validate it has all required env vars
- [ ] Fail fast with clear error message if required vars missing (e.g., "HR_DB_CONNECTION is required but not set")
- [ ] Support optional vars (DB_SSL, DB_SSL_CA_PATH) with defaults
- [ ] Support optional polling interval (defaults if not set): HR_POLL_INTERVAL_MINUTES, LEARNING_POLL_INTERVAL_MINUTES, etc.
- [ ] Export validated per-system config (map of system name → { dbType, dbConnection, pollInterval, ... })
- [ ] Unit tests verify validation logic for each database type, error messages for missing vars
- [ ] Integration tests verify that bootstrap can access validated per-system config
