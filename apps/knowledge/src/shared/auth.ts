import { Context } from "effect";

import type { AuthRole } from "./auth-token.ts";

// The authenticated caller's role, provided by the bearer middleware so
// handlers and authorization checks below it see one identity.
export class Auth extends Context.Service<Auth, { readonly role: AuthRole }>()(
  "knowledge/Auth"
) {}
