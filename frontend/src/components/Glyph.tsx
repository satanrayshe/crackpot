import { SYMBOLS } from "../lib/game";

const SHAPES = [
  <circle key="sun" cx="12" cy="12" r="8" />,
  <path key="moon" d="M15 3a9 9 0 1 0 6 13.5A8 8 0 0 1 15 3z" />,
  <polygon key="star" points="12,2.5 14.8,9 21.8,9.6 16.5,14.2 18.1,21 12,17.4 5.9,21 7.5,14.2 2.2,9.6 9.2,9" />,
  <path key="drop" d="M12 2.5c4 5 6.5 8.2 6.5 11.5a6.5 6.5 0 0 1-13 0C5.5 10.7 8 7.5 12 2.5z" />,
  <polygon key="peak" points="12,3.5 21.5,20 2.5,20" />,
  <polygon key="gem" points="12,2.5 21,12 12,21.5 3,12" />,
  <path key="cross" d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z" />,
  <polygon key="hive" points="12,2.5 20.5,7.25 20.5,16.75 12,21.5 3.5,16.75 3.5,7.25" />,
];

/** One of the eight code symbols. Each has its own shape as well as its own colour. */
export function Glyph({ symbol, size = 28 }: { symbol: number; size?: number }) {
  const meta = SYMBOLS[symbol];
  if (!meta) return null;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={meta.color} role="img" aria-label={meta.name}>
      {SHAPES[symbol]}
    </svg>
  );
}

export function LockIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <rect x="5" y="11" width="14" height="9" rx="1.5" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}
