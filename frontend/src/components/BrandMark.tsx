/** The envelope mark, drawn in the accent color. */
export function BrandMark({ large = false }: { large?: boolean }) {
  const size = large ? 72 : 36;
  return (
    <svg
      className={`brand__mark${large ? ' brand__mark--large' : ''}`}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      aria-hidden="true"
    >
      <rect
        x="4"
        y="9"
        width="40"
        height="30"
        rx="8"
        fill="var(--surface-solid)"
        stroke="color-mix(in srgb, var(--accent) 70%, var(--outline))"
        strokeWidth="1.5"
      />
      <path
        d="M6.5 13.5 21.4 25a4.2 4.2 0 0 0 5.2 0l14.9-11.5"
        fill="none"
        stroke="var(--accent)"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="38" cy="35" r="7" fill="#1e8e3e" />
      <path
        d="m34.8 35 2.2 2.2 4-4.2"
        fill="none"
        stroke="#fff"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
