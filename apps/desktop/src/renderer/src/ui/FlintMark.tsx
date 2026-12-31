import { useId } from "react";

const FLAP = "M0,0 H512 V96 L404,166 C388,177 378,188 366,204 C336,246 302,292 264,333 Q256,341 248,333 C210,292 176,246 146,204 C134,188 124,177 108,166 L0,96 Z";

/**
 * The Penfold mark: an envelope whose flap is a pen nib. Uses currentColor; `spark` lights the nib with the accent (brand
 * use). The same shapes make the app icon (build/icon.svg). Small sizes get a wider gap and lose the nib's slit, so it stays crisp.
 */
export function FlintMark({ size = 96, spark = false, className }: { size?: number; spark?: boolean; className?: string }) {
  const id = useId();
  const small = size <= 24;
  const k = small ? 1.6 : size < 64 ? 1.15 : 1;
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 512 512" fill="currentColor" role="img" aria-label="Penfold" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <clipPath id={`${id}c`}><rect x="56" y="96" width="400" height="320" rx="64" /></clipPath>
        <mask id={`${id}b`}>
          <rect width="512" height="512" fill="#fff" />
          <path d={FLAP} fill="#000" stroke="#000" strokeWidth={28 * k} strokeLinejoin="round" />
        </mask>
        <mask id={`${id}n`}>
          <rect width="512" height="512" fill="#fff" />
          <circle cx="256" cy="198" r={25 * Math.sqrt(k)} fill="#000" />
          {!small && <path d="M256,198 V360" stroke="#000" strokeWidth={14 * k} />}
        </mask>
      </defs>
      <g clipPath={`url(#${id}c)`}>
        <rect x="56" y="96" width="400" height="320" mask={`url(#${id}b)`} />
        <path d={FLAP} mask={`url(#${id}n)`} style={spark ? { fill: "var(--accent)" } : undefined} />
      </g>
    </svg>
  );
}
