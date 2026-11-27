// Today in India (IST, UTC+05:30), whatever the server's own time zone: a bill
// dated today at 01:00 IST must not be "in the future" on a UTC server.
export function todayIst(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10)
}
