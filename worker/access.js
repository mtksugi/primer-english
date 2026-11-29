import { createRemoteJWKSet, jwtVerify } from 'jose';
const keys = new Map();
export async function allowed(request, env) {
  const host = new URL(request.url).hostname;
  if (
    env.LOCAL_DEV === 'yes' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(host)
  )
    return true;
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token || !env.POLICY_AUD || !env.TEAM_DOMAIN) return false;
  try {
    if (!keys.has(env.TEAM_DOMAIN))
      keys.set(
        env.TEAM_DOMAIN,
        createRemoteJWKSet(new URL('/cdn-cgi/access/certs', env.TEAM_DOMAIN)),
      );
    const { payload } = await jwtVerify(token, keys.get(env.TEAM_DOMAIN), {
      algorithms: ['RS256'],
      issuer: env.TEAM_DOMAIN,
      audience: env.POLICY_AUD,
    });
    return Boolean(payload.sub && payload.email && payload.exp);
  } catch {
    return false;
  }
}
