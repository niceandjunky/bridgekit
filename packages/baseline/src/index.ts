// SPDX-License-Identifier: Apache-2.0
export {
  ApiDriver,
  extractApiRetryHint,
  shouldMockApiOutbound,
} from './api/api-driver.js';
export type {
  ApiDriverOptions,
  ApiRequest,
  ApiResponse,
  ApiRetryHint,
  ApiRetryHintPolicy,
} from './api/api-driver.js';

export {
  oauthAuthentication,
  staticBearerAuthentication,
} from './api/authentication.js';
export type {
  ApiAuthentication,
  AuthenticationRequest,
  OAuthTokenProvider,
} from './api/authentication.js';

export {
  classifyHttpStatus,
  isSuccessHttpStatus,
} from './api/http-status.js';

export {
  nextLinkPagination,
  offsetLimitPagination,
  pageNumberPagination,
} from './api/pagination.js';
export type {
  NextLinkPaginationOptions,
  OffsetLimitPaginationOptions,
  PageNumberPaginationOptions,
  PaginationContext,
  PaginationPolicy,
} from './api/pagination.js';

export {
  classifySqliteFailure,
  SqliteDriver,
} from './sqlite/sqlite-driver.js';
export type {
  SqliteDriverOptions,
  SqliteFailure,
  SqliteOutcome,
  SqliteSuccess,
} from './sqlite/sqlite-driver.js';

export {
  DatabaseAdapterError,
} from './database/database-session.js';
export type {
  DatabaseFailureKind,
  DatabaseFailureOptions,
  DatabaseHealth,
  DatabaseResult,
  DatabaseRow,
  DatabaseSession,
  DatabaseTransaction,
} from './database/database-session.js';

export { createDatabaseAdapter } from './database/database-adapter-factory.js';
