import { useEffect, useState } from "react";
import { Anchor, Button, Divider, Group, PinInput, Stack, Text, TextInput } from "@mantine/core";
import { IconBrandGithub, IconMail } from "@tabler/icons-react";
import { useI18n } from "../../../i18n";
import { ApiError } from "../../../lib/api";
import { devSignIn, emailSignIn, githubSignInUrl, googleSignInUrl, sendEmailCode } from "../api/useMe";
import type { Me } from "../types";

/**
 * Every way in, wherever someone has to sign in (the front page, a phone approving a
 * car or an app): Google, GitHub, a code sent to the email. Each shows only when the
 * server has it configured. `next` is where Google and GitHub come back to.
 */
export function SignInOptions({ me, next = "/", onSignedIn }: { me: Me; next?: string; onSignedIn: () => void }) {
  const { t } = useI18n();
  const hasOAuth = me.google_enabled || me.github_enabled;
  return (
    <Stack gap="md" maw="measureSm">
      {hasOAuth ? (
        <Stack gap="xs">
          <Group gap="sm">
            {me.google_enabled ? (
              <Button size="md" variant="white" color="dark" leftSection={<GoogleMark />} onClick={() => window.location.assign(googleSignInUrl(next))}>
                {t.hero.google}
              </Button>
            ) : null}
            {me.github_enabled ? (
              <Button size="md" variant="default" leftSection={<IconBrandGithub size={18} />} onClick={() => window.location.assign(githubSignInUrl(next))}>
                {t.hero.github}
              </Button>
            ) : null}
          </Group>
          <Text size="sm" c="dimmed">
            {t.hero.newHere}
          </Text>
          <Text size="sm" c="dimmed">
            {t.signin.oauthNote}
          </Text>
        </Stack>
      ) : null}
      {me.email_enabled ? <EmailCode showDivider={hasOAuth} onSignedIn={onSignedIn} /> : null}
      {/* No buttons above it: the "no separate sign-up" line still sits with the way in. */}
      {!hasOAuth && me.email_enabled ? (
        <Text size="sm" c="dimmed">
          {t.hero.newHere}
        </Text>
      ) : null}
      {me.dev_login ? <DevSignIn onSignedIn={onSignedIn} /> : null}
    </Stack>
  );
}

function EmailCode({ showDivider, onSignedIn }: { showDivider: boolean; onSignedIn: () => void }) {
  const { t, lang } = useI18n();
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = window.setTimeout(() => setWait(wait - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [wait]);

  const explain = (err: unknown) => {
    const status = err instanceof ApiError ? err.status : 0;
    setError(
      status === 400 ? t.signin.wrong : status === 429 ? t.signin.tooMany : status === 422 ? t.signin.invalid : t.signin.notSent,
    );
  };

  const send = async (to: string) => {
    setBusy(true);
    setError("");
    try {
      const started = await sendEmailCode(to, lang);
      setSentTo(to);
      setCode("");
      setWait(started.resend_after);
    } catch (err) {
      explain(err);
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    if (!sentTo) return;
    setBusy(true);
    setError("");
    try {
      await emailSignIn(sentTo, code);
      onSignedIn();
    } catch (err) {
      explain(err);
      setBusy(false);
    }
  };

  return (
    <Stack gap="sm">
      {showDivider ? <Divider label={t.signin.or} labelPosition="center" /> : null}
      {sentTo === null ? (
        <Group
          component="form"
          gap="xs"
          wrap="nowrap"
          onSubmit={(e) => {
            e.preventDefault();
            send(email.trim());
          }}
        >
          <TextInput
            flex={1}
            type="email"
            autoComplete="email"
            aria-label={t.signin.email}
            placeholder="you@example.com"
            leftSection={<IconMail size={18} />}
            value={email}
            onChange={(e) => setEmail(e.currentTarget.value)}
            required
          />
          <Button type="submit" size="md" variant="default" disabled={busy || !email.includes("@")}>
            {t.signin.send}
          </Button>
        </Group>
      ) : (
        <>
          <Text size="sm" c="dimmed">
            {t.signin.sentTo}{" "}
            <Text span c="bright" fw={600}>
              {sentTo}
            </Text>
          </Text>
          <Group
            component="form"
            gap="xs"
            onSubmit={(e) => {
              e.preventDefault();
              verify();
            }}
          >
            <PinInput
              length={6}
              type="number"
              oneTimeCode
              aria-label={t.signin.code}
              value={code}
              onChange={setCode}
              autoFocus
              size="md"
            />
            <Button type="submit" size="md" disabled={busy || code.length !== 6}>
              {t.signin.submit}
            </Button>
          </Group>
          <Group gap="lg">
            <Anchor component="button" type="button" size="sm" c="dimmed" disabled={busy || wait > 0} onClick={() => send(sentTo)}>
              {wait > 0 ? t.signin.resendIn.replace("{s}", String(wait)) : t.signin.resend}
            </Anchor>
            <Anchor
              component="button"
              type="button"
              size="sm"
              c="dimmed"
              onClick={() => {
                setSentTo(null);
                setError("");
              }}
            >
              {t.signin.other}
            </Anchor>
          </Group>
        </>
      )}
      {error ? (
        <Text size="sm" c="red">
          {error}
        </Text>
      ) : null}
    </Stack>
  );
}

function DevSignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [email, setEmail] = useState("");
  return (
    <Group
      component="form"
      gap="xs"
      wrap="nowrap"
      onSubmit={(e) => {
        e.preventDefault();
        devSignIn(email).then(onSignedIn);
      }}
    >
      <TextInput flex={1} name="email" placeholder="dev sign-in: you@example.com" value={email} onChange={(e) => setEmail(e.currentTarget.value)} />
      <Button type="submit" size="md" variant="default">
        Go
      </Button>
    </Group>
  );
}

/** Google's own multi-colour "G" (its sign-in branding asks for it, so not a mono icon). */
function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}
