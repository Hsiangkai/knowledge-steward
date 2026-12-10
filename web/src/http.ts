export const SESSION_ENDED = "Your session has ended. Log in again to continue.";

/** Thrown when the Cloudflare Access session has ended and the API answers with a login redirect. */
export class AuthExpiredError extends Error {
  name = "AuthExpiredError";
}

/**
 * fetch() that does not follow redirects: behind Cloudflare Access an expired session turns every API
 * call into a redirect to the login page, which fetch cannot follow cross-origin. Report it instead,
 * and let the UI offer a fresh login.
 */
export async function request(input: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(input, { ...init, redirect: "manual" });
  const signingIn = input.endsWith("/api/login");
  if (res.type === "opaqueredirect" || (res.status === 401 && !signingIn) || (res.status >= 300 && res.status < 400)) {
    window.dispatchEvent(new Event("ks:auth-expired"));
    throw new AuthExpiredError(SESSION_ENDED);
  }
  return res;
}
