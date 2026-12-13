import { type FormEvent, useState } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { authClient } from '@/lib/auth-client'

type View = 'signIn' | 'signUp'

const VIEWS: Record<View, { title: string; description: string; submit: string }> = {
  signIn: { title: 'Sign in', description: 'Watch your boards and send them things.', submit: 'Sign in' },
  signUp: { title: 'Create your account', description: 'One account holds your boards, their keys and their rows.', submit: 'Create account' },
}

export function Auth() {
  const [view, setView] = useState<View>('signIn')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const email = String(form.get('email'))
    const password = String(form.get('password'))
    setPending(true)
    setError('')
    const { error } = await (view === 'signIn'
      ? authClient.signIn.email({ email, password })
      : authClient.signUp.email({ name: String(form.get('name')), email, password }))
    setPending(false)
    if (error) setError(error.message ?? 'That did not work.')
  }

  const { title, description, submit: submitLabel } = VIEWS[view]
  return (
    <main className="grid min-h-dvh place-items-center bg-muted/40 px-4 py-10">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <p className="text-center text-lg font-semibold tracking-tight">Arduino Control</p>
        <Card>
          <CardHeader>
            <CardTitle>{title}</CardTitle>
            <CardDescription>{description}</CardDescription>
          </CardHeader>
          <CardContent>
            <form key={view} onSubmit={submit}>
              <FieldGroup>
                {error && (
                  <Alert variant="destructive">
                    <AlertDescription>{error}</AlertDescription>
                  </Alert>
                )}
                {view === 'signUp' && (
                  <Field>
                    <FieldLabel htmlFor="name">Name</FieldLabel>
                    <Input id="name" name="name" autoComplete="name" maxLength={80} required />
                  </Field>
                )}
                <Field>
                  <FieldLabel htmlFor="email">Email</FieldLabel>
                  <Input id="email" name="email" type="email" autoComplete="username" required />
                </Field>
                <Field>
                  <FieldLabel htmlFor="password">Password</FieldLabel>
                  <Input
                    id="password"
                    name="password"
                    type="password"
                    autoComplete={view === 'signIn' ? 'current-password' : 'new-password'}
                    minLength={8}
                    maxLength={128}
                    required
                  />
                </Field>
                <Button type="submit" disabled={pending}>
                  {pending && <Spinner data-icon="inline-start" />}
                  {submitLabel}
                </Button>
              </FieldGroup>
            </form>
          </CardContent>
        </Card>
        <p className="text-center text-sm text-muted-foreground">
          {view === 'signIn' ? 'No account yet? ' : 'Back to '}
          <Button
            variant="link"
            className="h-auto p-0"
            onClick={() => {
              setError('')
              setView(view === 'signIn' ? 'signUp' : 'signIn')
            }}
          >
            {view === 'signIn' ? 'Create one' : 'sign in'}
          </Button>
        </p>
      </div>
    </main>
  )
}
