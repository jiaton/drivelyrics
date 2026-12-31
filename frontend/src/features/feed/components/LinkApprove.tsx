import { useEffect, useState } from "react";
import { Button, Code, Group, Switch, Text } from "@mantine/core";
import { PageShell } from "../../../components/shared/PageShell";
import { fill } from "../../../i18n/rich";
import { useI18n } from "../../../i18n";
import { api } from "../../../lib/api";
import type { Schema } from "../../../lib/schema";
import { SignInOptions } from "../../auth/components/SignInOptions";
import type { Me } from "../../auth/types";

type LinkInfo = Schema<"LinkInfo">;

/** /link?code=…: a receiver (the Home Assistant integration) asked to be linked to an
 * account; approving gives it its own feed token, which the user never has to copy. */
export function LinkApprove({ me, onSignedIn }: { me: Me; onSignedIn: () => void }) {
  const { t } = useI18n();
  const tl = t.link;
  const code = new URLSearchParams(window.location.search).get("code") ?? "";
  const [info, setInfo] = useState<LinkInfo | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "busy" | "approved" | "denied" | "gone" | "error">("loading");
  const [message, setMessage] = useState("");
  const [useFeed, setUseFeed] = useState(true);
  const [notSwitched, setNotSwitched] = useState(false);
  const signedIn = Boolean(me.user);

  useEffect(() => {
    if (!signedIn) return;
    api<LinkInfo>(`/api/feed/link?code=${encodeURIComponent(code)}`)
      .then((next) => {
        setInfo(next);
        setState("ready");
      })
      .catch(() => setState("gone"));
  }, [code, signedIn]);

  if (!me.user) {
    const here = `/link?code=${encodeURIComponent(code)}`;
    return (
      <PageShell title={tl.title}>
        <Text c="dimmed">{tl.needSignIn}</Text>
        <SignInOptions me={me} next={here} onSignedIn={onSignedIn} />
      </PageShell>
    );
  }

  const decide = async (approve: boolean) => {
    setState("busy");
    try {
      if (!approve) {
        await api("/api/feed/link/deny", { method: "POST", json: { code } });
        setState("denied");
        return;
      }
      await api("/api/feed/link/approve", { method: "POST", json: { code } });
      // Linked from here on, and the code is used up: a failed switch is a note, not an error.
      if (useFeed) await api("/api/now-playing/source", { method: "PUT", json: { source: "feed" } }).catch(() => setNotSwitched(true));
      setState("approved");
    } catch (err) {
      setState("error");
      setMessage((err as Error).message);
    }
  };

  const name = info?.client_name ?? "";
  return (
    <PageShell title={name ? fill(tl.titleNamed, { name }) : tl.title}>
      {state === "loading" ? <Text c="dimmed">…</Text> : null}
      {state === "gone" ? <Text>{tl.expired}</Text> : null}
      {state === "approved" ? <Text size="lg">{fill(tl.done, { name })}</Text> : null}
      {state === "approved" && notSwitched ? <Text c="dimmed">{tl.notSwitched}</Text> : null}
      {state === "denied" ? <Text>{tl.deniedDone}</Text> : null}
      {state === "ready" || state === "busy" || state === "error" ? (
        <>
          <Text>
            {fill(tl.intro, { name })}{" "}
            <Text span fw={600}>
              {me.user.email}
            </Text>
          </Text>
          <Text c="dimmed">{tl.scope}</Text>
          <Text>{tl.codeCheck}</Text>
          <Group>
            <Code fz="xl" fw={700}>
              {info?.code}
            </Code>
          </Group>
          <Switch label={tl.useFeed} checked={useFeed} onChange={(e) => setUseFeed(e.currentTarget.checked)} />
          {state === "error" ? <Text c="red">{message === "code not found or expired" ? tl.expired : message}</Text> : null}
          <Group>
            <Button onClick={() => decide(true)} loading={state === "busy"}>
              {tl.approve}
            </Button>
            <Button variant="subtle" color="gray" onClick={() => decide(false)} disabled={state === "busy"}>
              {tl.deny}
            </Button>
          </Group>
        </>
      ) : null}
    </PageShell>
  );
}
