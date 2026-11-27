import {
  Alert,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@rbp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { KeyRoundIcon } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Screen } from '@/components/screen';
import { env } from '@/lib/env';
import { supports } from '@/lib/integration';
import { adminApi, verifyAdminKey } from '../api/admin-api';
import { adminKeys } from '../api/queries';
import { MOCK_ADMIN_KEY, useAdminKey } from '../lib/admin-key';
import { DEMO_ADMIN_LOGINS, DEMO_ADMIN_PASSWORD } from '../lib/demo-logins';
import { adminErrorText, isKeyRejected } from '../lib/error-text';
import { Field } from './field';

/** ADM-000: sign in as a named admin, or unlock with the platform admin key. */
export function AdminKeyGate() {
  const setKey = useAdminKey((s) => s.setKey);
  const qc = useQueryClient();
  const accounts = supports('adminAuth');
  const demo = env.adminApi === 'mock';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };

  const signIn = (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Enter your email and password.');
      return;
    }
    void run(async () => {
      try {
        const session = await adminApi.login(email.trim(), password);
        qc.removeQueries({ queryKey: adminKeys.all });
        setKey(session.token);
      } catch (err) {
        setError(isKeyRejected(err) ? 'Email or password is incorrect.' : adminErrorText(err));
      }
    });
  };

  const unlock = (e: FormEvent) => {
    e.preventDefault();
    const key = value.trim();
    if (!key) {
      setError('Enter the admin key.');
      return;
    }
    void run(async () => {
      try {
        const tenants = await verifyAdminKey(key);
        qc.removeQueries({ queryKey: adminKeys.all });
        qc.setQueryData(adminKeys.tenants, tenants);
        setKey(key);
      } catch (err) {
        setError(isKeyRejected(err) ? 'That admin key was not accepted.' : adminErrorText(err));
      }
    });
  };

  const keyForm = (
    <form className="space-y-4" onSubmit={unlock}>
      <Field
        label="Admin key"
        hint={
          demo ? (
            <>
              <code className="font-mono">{MOCK_ADMIN_KEY}</code> opens the demo data (every
              feature). Your server's key opens the live server (list and create today).
            </>
          ) : undefined
        }
      >
        {(id) => (
          <Input
            id={id}
            type="password"
            autoComplete="off"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
      </Field>
      {error && <Alert tone="danger">{error}</Alert>}
      <Button type="submit" className="w-full" loading={busy}>
        Unlock
      </Button>
    </form>
  );

  return (
    <Screen id="ADM-000" title="Platform admin">
      <div className="flex min-h-[70vh] items-center justify-center p-4">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <KeyRoundIcon className="size-5" aria-hidden />
              Platform admin
            </CardTitle>
            <CardDescription>
              Manage every business on the platform. Your session lasts for this browser tab.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {accounts ? (
              <Tabs defaultValue="signin" onValueChange={() => setError(null)}>
                <TabsList className="mb-4 w-full">
                  <TabsTrigger value="signin" className="flex-1">
                    Sign in
                  </TabsTrigger>
                  <TabsTrigger value="key" className="flex-1">
                    Admin key
                  </TabsTrigger>
                </TabsList>
                <TabsContent value="signin">
                  <form className="space-y-4" onSubmit={signIn}>
                    <Field label="Email">
                      {(id) => (
                        <Input
                          id={id}
                          type="email"
                          autoComplete="username"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                        />
                      )}
                    </Field>
                    <Field label="Password">
                      {(id) => (
                        <Input
                          id={id}
                          type="password"
                          autoComplete="current-password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                      )}
                    </Field>
                    {error && <Alert tone="danger">{error}</Alert>}
                    <Button type="submit" className="w-full" loading={busy}>
                      Sign in
                    </Button>
                    {demo && (
                      <div className="space-y-1 text-xs text-muted-foreground">
                        <p>Demo logins (password {DEMO_ADMIN_PASSWORD}):</p>
                        <ul className="space-y-0.5">
                          {DEMO_ADMIN_LOGINS.map((l) => (
                            <li key={l.email}>
                              <button
                                type="button"
                                className="font-mono underline-offset-2 hover:underline"
                                onClick={() => {
                                  setEmail(l.email);
                                  setPassword(DEMO_ADMIN_PASSWORD);
                                }}
                              >
                                {l.email}
                              </button>{' '}
                              · {l.role}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </form>
                </TabsContent>
                <TabsContent value="key">{keyForm}</TabsContent>
              </Tabs>
            ) : (
              keyForm
            )}
          </CardContent>
        </Card>
      </div>
    </Screen>
  );
}
