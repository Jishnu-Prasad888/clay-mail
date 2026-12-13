/** The envelope with its approval mark, and the name beside it. */
export function BrandMark({ large = false }: { large?: boolean }) {
  const size = large ? 44 : 20;
  return (
    <span className={`brand${large ? ' brand--large' : ''}`}>
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <rect x="1" y="4" width="22" height="16" rx="5" fill="var(--accent)" />
        <path
          d="m5.5 8.8 4.9 3.7a2.7 2.7 0 0 0 3.2 0l4.9-3.7"
          fill="none"
          stroke="#fff"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span className="brand__name">
        clay<b>mail</b>
      </span>
    </span>
  );
}
