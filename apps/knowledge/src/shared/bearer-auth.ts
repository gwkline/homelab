import { Effect, Layer, Redacted } from "effect";
import {
  HttpApiError,
  HttpApiMiddleware,
  HttpApiSecurity,
} from "effect/http-api";
import type { HttpApiEndpoint } from "effect/http-api";

import type { AuthRole, AuthTokens } from "./auth-token.ts";
import { roleAllowsPath, roleForToken } from "./auth-token.ts";
import { Auth } from "./auth.ts";

// slop: HttpApiMiddleware.Service builds the middleware key through a factory
// call; the runtime class is correct and the lint autofix would corrupt it.
// oxlint-disable-next-line unicorn/throw-new-error
export class BearerAuth extends HttpApiMiddleware.Service<
  BearerAuth,
  { provides: Auth }
>()("knowledge/BearerAuth", {
  error: [HttpApiError.Unauthorized, HttpApiError.Forbidden],
  security: { bearer: HttpApiSecurity.bearer },
}) {}

export const allowsByPath = (
  role: AuthRole,
  endpoint: HttpApiEndpoint.Top
): boolean => roleAllowsPath(role, endpoint.path);

// The token is compared here rather than in each service, so both knowledge
// services answer the same 401 for an unknown token and 403 for a search
// token reaching an admin route.
export const bearerAuthLayer = (
  tokens: AuthTokens,
  allows: (
    role: AuthRole,
    endpoint: HttpApiEndpoint.Top
  ) => boolean = allowsByPath
): Layer.Layer<BearerAuth> =>
  Layer.succeed(BearerAuth)({
    bearer: (effect, { credential, endpoint }) => {
      const role = roleForToken(Redacted.value(credential), tokens);
      if (role === null) {
        return Effect.fail(new HttpApiError.Unauthorized({}));
      }
      if (!allows(role, endpoint)) {
        return Effect.fail(new HttpApiError.Forbidden({}));
      }
      return Effect.provideService(effect, Auth, Auth.of({ role }));
    },
  });
