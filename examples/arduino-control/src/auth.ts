import { apiKey } from '@better-auth/api-key'
import { betterAuth } from 'better-auth'
import { bearer } from 'better-auth/plugins'

export interface AuthEnv {
  DB: D1Database
  BETTER_AUTH_SECRET: string
}

// Accounts for the web page and for boards.
export function createAuth(env: AuthEnv, origin: string) {
  return betterAuth({
    appName: 'Arduino Control',
    baseURL: origin,
    basePath: '/api/auth',
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [origin],
    emailAndPassword: { enabled: true },
    plugins: [
      // A board that signed in holds a session token and no cookie.
      bearer(),
      // A board key. Boards reconnect whenever their network drops, so its uses are not counted.
      apiKey({ defaultPrefix: 'ard_', rateLimit: { enabled: false } }),
    ],
  })
}
