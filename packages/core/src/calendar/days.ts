/** A calendar day some days away ("2026-12-30", 2 is "2027-01-01"). */
export const addDays = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
