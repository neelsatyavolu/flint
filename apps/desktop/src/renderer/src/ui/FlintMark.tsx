/**
 * The Flint mark: an F struck from three pieces of flint, the short one lit. Uses currentColor; `spark` lights the short
 * piece with the accent (brand use). The same shapes make the app icon (build/icon.svg).
 */
export function FlintMark({ size = 96, spark = false, className }: { size?: number; spark?: boolean; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="267 279 512 512" fill="currentColor" stroke="currentColor" strokeWidth={22} strokeLinejoin="round" role="img" aria-label="Flint" xmlns="http://www.w3.org/2000/svg">
      <polygon points="330,300 716,300 640,416 446,416" />
      <polygon points="330,356 440,470 440,724 330,770" />
      <polygon points="492,486 640,486 580,590 492,590" style={spark ? { fill: "var(--accent)", stroke: "var(--accent)" } : undefined} />
    </svg>
  );
}
