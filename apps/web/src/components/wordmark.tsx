/** Two offset ledger lines and one that spans both. */
export const Mark = ({ size }: { size: number }) => (
  <svg aria-hidden viewBox="0 0 24 24" width={size} height={size} fill="none" strokeWidth="2.75">
    <path d="M2 6h13M9 18h13" stroke="currentColor" />
    <path d="M2 12h20" className="stroke-signal-text in-[.on-deep]:stroke-signal" />
  </svg>
);

export function Wordmark({ size = 21 }: { size?: number }) {
  return <span className="display inline-flex items-center gap-2 leading-none" style={{ fontSize: size }}><Mark size={size} />PaySync</span>;
}
