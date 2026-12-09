/** A server-rendered QR code (SVG markup from /api/auth/pair/start) on a white tile; blank while it loads. */
export function QrCode({ svg, label }: { svg: string | null; label: string }) {
  return <div className="qr-code" role="img" aria-label={label} dangerouslySetInnerHTML={svg ? { __html: svg } : undefined} />;
}
