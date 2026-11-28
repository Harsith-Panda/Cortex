import type { Volatility } from "./volatility";
import { WINDOWS } from "./volatility";

export type Zone = "green" | "amber" | "red";
export type FreshnessAction = "serve" | "serve_and_probe" | "probe_first";

const RECHECK = /\b(?:changed|since)\b|\bstill\s+(?:correct|right|true|valid|accurate)\b|\bup[- ]to[- ]date\b|\b(?:re-?check|double[- ]check)\b/i;
const STAKES = /\b(?:sign|budget|contract|purchase|decide)\b|\bannual\s+plan\b/i;

export function zoneAt(ageSeconds: number, trustS: number, shelfS: number): Zone {
  if (ageSeconds <= trustS) return "green";
  if (ageSeconds <= shelfS) return "amber";
  return "red";
}

export function asksRecheck(text: string): boolean {
  return RECHECK.test(text);
}

export function hasStakes(text: string): boolean {
  return STAKES.test(text);
}

/** `as of 15:30` in the user's zone. Code writes this; the model does not. */
export function asOfStamp(observedAt: Date, timeZone: string): string {
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(observedAt);
  return `as of ${time}`;
}

export function freshnessDecision(input: {
  volatility: Volatility;
  observedAt: Date;
  now: Date;
  userText: string;
  timeZone: string;
}): {
  zone: Zone;
  action: FreshnessAction;
  reason: "zone" | "recheck" | "stakes";
  asOf: string;
  residualRisk: boolean;
  ageSeconds: number;
  trustS: number;
  shelfS: number;
} {
  const window = WINDOWS[input.volatility];
  const ageSeconds = Math.max(0, Math.floor((input.now.getTime() - input.observedAt.getTime()) / 1000));
  const zone = zoneAt(ageSeconds, window.trustS, window.shelfS);
  const asOf = asOfStamp(input.observedAt, input.timeZone);
  if (asksRecheck(input.userText)) {
    return {
      zone,
      action: zone === "red" ? "probe_first" : "serve_and_probe",
      reason: "recheck",
      asOf,
      residualRisk: false,
      ageSeconds,
      ...window,
    };
  }
  if (zone === "green" && hasStakes(input.userText)) {
    return { zone, action: "serve_and_probe", reason: "stakes", asOf, residualRisk: false, ageSeconds, ...window };
  }
  if (zone === "green") {
    return { zone, action: "serve", reason: "zone", asOf, residualRisk: true, ageSeconds, ...window };
  }
  if (zone === "amber") {
    return { zone, action: "serve_and_probe", reason: "zone", asOf, residualRisk: false, ageSeconds, ...window };
  }
  return { zone, action: "probe_first", reason: "zone", asOf, residualRisk: false, ageSeconds, ...window };
}
