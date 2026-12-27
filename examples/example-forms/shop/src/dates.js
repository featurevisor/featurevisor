// Days in UTC, so the browser and the server name the same one, such as 2026-12-20.
export const today = () => new Date().toISOString().slice(0, 10)

// The latest birth date of someone who is 18. Eighteen years before 29 February
// is no date, so on that day it is the 28th.
export const eighteenYearsAgo = (day = today()) =>
  `${Number(day.slice(0, 4)) - 18}${day.slice(4)}`.replace('-02-29', '-02-28')
