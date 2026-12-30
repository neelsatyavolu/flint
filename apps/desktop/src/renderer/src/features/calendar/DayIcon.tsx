/** The menu bar's calendar page with today's number, as in main/calendar/tray-icon.ts. `size` is its height. */
export function DayIcon({ day, size = 18 }: { day: number; size?: number }) {
  return (
    <svg width={(size * 22) / 18} height={size} viewBox="0 0 22 18" fill="currentColor" aria-hidden>
      <rect x="1.625" y="1.125" width="18.75" height="15.75" rx="3.875" fill="none" stroke="currentColor" strokeWidth="1.25" />
      <path d="M2.25 4h17.5a3.25 3.25 0 0 0-3.25-2.25h-11A3.25 3.25 0 0 0 2.25 4Z" opacity="0.32" />
      <text x="11" y="13" textAnchor="middle" fontFamily="-apple-system, system-ui, sans-serif" fontWeight="700" fontSize="10.5">{day}</text>
    </svg>
  );
}
