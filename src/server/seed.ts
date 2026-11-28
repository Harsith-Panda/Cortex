import { mkdirSync } from "node:fs";
import path from "node:path";
import { openLedger } from "../core/ledger/db";
import { demoClock, seedDemo } from "./demo";
import { loadEnv } from "./env";
import { DEMO_SEEDED_ON, DEMO_TODAY_ISO } from "../shared/samples";

const env = loadEnv();
if (env.DB_PATH !== ":memory:") mkdirSync(path.dirname(env.DB_PATH), { recursive: true });
const wrote = seedDemo(openLedger(env.DB_PATH), demoClock(), env.USER_TIMEZONE, { refresh: true });
console.log(
  wrote
    ? `Seeded demo history (today ${DEMO_TODAY_ISO.slice(0, 10)}, pack as of ${DEMO_SEEDED_ON}).`
    : "Demo history already matched expected dates.",
);
