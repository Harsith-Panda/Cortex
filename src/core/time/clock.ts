/** A clock the rest of the app can replace in tests. Date math never calls `Date.now()` itself. */
export interface Clock {
  now(): Date;
}

export function systemClock(): Clock {
  return { now: () => new Date() };
}

/** Each call returns a new Date so a caller cannot move the clock by mutating one result. */
export function fixedClock(instant: string | Date): Clock {
  const time = new Date(instant).getTime();
  if (Number.isNaN(time)) {
    throw new Error(`Invalid instant: ${String(instant)}`);
  }
  return { now: () => new Date(time) };
}
