// SPDX-License-Identifier: Apache-2.0
export interface AuthenticationRequest {
  readonly url: string;
  readonly headers: Record<string, string>;
}

export type ApiAuthentication = (
  request: AuthenticationRequest,
) => void | Promise<void>;

export function staticBearerAuthentication(token: string): ApiAuthentication {
  return ({ headers }) => {
    headers.Authorization = `Bearer ${token}`;
  };
}

export const bearerAuthentication = staticBearerAuthentication;

export interface OAuthTokenProvider {
  getAccessToken(): string | Promise<string>;
}

export function oauthAuthentication(
  tokenProvider: OAuthTokenProvider,
  refresh?: () => void | Promise<void>,
): ApiAuthentication {
  return async ({ headers }) => {
    await refresh?.();
    const token = await tokenProvider.getAccessToken();
    headers.Authorization = `Bearer ${token}`;
  };
}

export const oauthTokenAuthentication = oauthAuthentication;
