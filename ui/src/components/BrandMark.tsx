export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <rect
        x="1"
        y="1"
        width="30"
        height="30"
        rx="5"
        fill="var(--ink-primary)"
      />
      <circle
        cx="16"
        cy="16"
        r="8.5"
        fill="none"
        stroke="var(--accent-primary)"
        strokeWidth="2"
      />
      <circle cx="16" cy="16" r="2.75" fill="var(--accent-primary)" />
      <path
        d="M16 4v3.5M16 24.5V28M4 16h3.5M24.5 16H28"
        stroke="var(--bg-canvas)"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}
