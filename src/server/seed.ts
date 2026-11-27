import { mkdirSync } from "node:fs";
import path from "node:path";
import { systemClock } from "../core/time/clock";
import { openLedger } from "../core/ledger/db";
import { seedDemo } from "./demo";
import { loadEnv } from "./env";

const env = loadEnv();
if (env.DB_PATH !== ":memory:") mkdirSync(path.dirname(env.DB_PATH), { recursive: true });
const wrote = seedDemo(openLedger(env.DB_PATH), systemClock(), env.USER_TIMEZONE);
console.log(wrote ? "Seeded demo history." : "Database already has turns. Left it unchanged.");
