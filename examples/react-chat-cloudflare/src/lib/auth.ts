import { createAuthClient } from 'better-auth/react'
import { organizationClient } from 'better-auth/client/plugins'

/** Accounts and orgs: Better Auth over HTTP, against D1. The chat itself never goes through here. */
export const authClient = createAuthClient({ plugins: [organizationClient()] })

export type Org = (typeof authClient.$Infer)['Organization']
