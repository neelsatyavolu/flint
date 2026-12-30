/** The menu bar's calendar page with today's number, as in main/calendar/tray-icon.ts. */
export function DayIcon({ day, size = 18 }: { day: number; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="currentColor" aria-hidden>
      <path fillRule="evenodd" d="M4.7 1.5h8.6a3.2 3.2 0 0 1 3.2 3.2v8.6a3.2 3.2 0 0 1-3.2 3.2H4.7a3.2 3.2 0 0 1-3.2-3.2V4.7a3.2 3.2 0 0 1 3.2-3.2ZM2.75 4v9.3a1.95 1.95 0 0 0 1.95 1.95h8.6a1.95 1.95 0 0 0 1.95-1.95V4Z" />
      <text x="9" y="12.75" textAnchor="middle" fontFamily="system-ui, sans-serif" fontWeight="700" fontSize="8.8" letterSpacing="-0.15">{day}</text>
    </svg>
  );
}
