export function ErrorState({ message, detail }: { message: string; detail?: string }) {
  return (
    <div
      role="alert"
      style={{
        display: "flex",
        height: "100%",
        flexDirection: "column",
        gap: "0.75rem",
        alignItems: "center",
        justifyContent: "center",
        color: "var(--color-error)",
        fontSize: "var(--font-size-inactive)",
        textAlign: "center",
        padding: "0 2rem",
      }}
    >
      {message}
      {detail ? <span style={{ color: "var(--color-fg-dim)", fontSize: "1rem" }}>{detail}</span> : null}
    </div>
  );
}
