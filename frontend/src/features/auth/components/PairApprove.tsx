import { useEffect, useState } from "react";
import { Button, Paper, Stack, Text, TextInput } from "@mantine/core";
import { PageShell } from "../../../components/shared/PageShell";
import { useI18n } from "../../../i18n";
import { api, ApiError } from "../../../lib/api";
import { fill } from "../../../i18n/rich";
import { pairInfo } from "../api/sessions";
import type { PairInfo } from "../types";
import { SignInOptions } from "./SignInOptions";
import type { Me } from "../types";

/** The phone side of pairing (/pair?code=…): reached by scanning the car's QR code. */
export function PairApprove({ me, onSignedIn }: { me: Me; onSignedIn: () => void }) {
  const { t } = useI18n();
  const [code, setCode] = useState(new URLSearchParams(window.location.search).get("code") ?? "");
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  const [message, setMessage] = useState("");
  const here = `/pair?code=${encodeURIComponent(code)}`;
  // Which device shows this code: looked up once the code is complete, so the owner can
  // tell their own screen from one someone else wants approved.
  const [info, setInfo] = useState<PairInfo | "unknown" | null>(null);
  const complete = code.replace(/\W/g, "").length >= 6;
  const signedIn = me.user !== null;
  useEffect(() => {
    setInfo(null);
    if (!signedIn || !complete) return;
    let live = true;
    pairInfo(code)
      .then((found) => live && setInfo(found))
      .catch((err) => {
        if (!live) return;
        setInfo("unknown");
        if (err instanceof ApiError && err.status === 429) {
          setState("error");
          setMessage(err.message);
        }
      });
    return () => {
      live = false;
    };
  }, [code, complete, signedIn]);

  if (!me.user) {
    return (
      <PageShell title={t.pair.title}>
        <Text c="dimmed">{t.pair.needSignIn}</Text>
        <SignInOptions me={me} next={here} onSignedIn={onSignedIn} />
      </PageShell>
    );
  }

  const approve = () => {
    setState("busy");
    api("/api/auth/pair/approve", { method: "POST", json: { code } })
      .then(() => setState("done"))
      .catch((err: Error) => {
        setState("error");
        setMessage(err.message);
      });
  };

  if (state === "done") {
    return (
      <PageShell title={t.pair.title}>
        <Text size="lg">{t.pair.done}</Text>
      </PageShell>
    );
  }

  return (
    <PageShell title={t.pair.title}>
      <Text c="dimmed">
        {t.pair.warning}{" "}
        <Text span c="bright" fw={600}>
          {me.user.email}
        </Text>{" "}
        {t.pair.warningEnd}
      </Text>
      <TextInput
        label={t.pair.codeLabel}
        value={code}
        onChange={(e) => setCode(e.currentTarget.value.toUpperCase())}
        autoCapitalize="characters"
      />
      {info && info !== "unknown" ? (
        <Paper withBorder p="md" radius="md">
          <Stack gap="3xs">
            <Text size="sm" c="dimmed">
              {t.pair.asking}
            </Text>
            <Text size="lg">{info.device || t.pair.unknownDevice}</Text>
            <Text size="sm" c="dimmed">
              {info.location || t.pair.unknownPlace} ·{" "}
              {fill(t.pair.askedAt, { time: new Date(info.asked_at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) })}
            </Text>
            <Text size="sm" c="dimmed" mt="xs">
              {t.pair.notYours}
            </Text>
          </Stack>
        </Paper>
      ) : null}
      {info === "unknown" && state !== "error" ? <Text c="red">{t.pair.expired}</Text> : null}
      {state === "error" ? <Text c="red">{message === "code not found or expired" ? t.pair.expired : message}</Text> : null}
      <Button onClick={approve} disabled={!info || info === "unknown"} loading={state === "busy"}>
        {t.pair.approve}
      </Button>
    </PageShell>
  );
}
