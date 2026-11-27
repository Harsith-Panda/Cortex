import { createApp, type ClientMode } from "./app";
import { loadEnv } from "./env";
import { providerSummary } from "./health";

const env = loadEnv();
const client: ClientMode = process.env.NODE_ENV === "production" ? "static" : "vite";
const app = await createApp(env, client);

app.listen(env.PORT, env.HOST, () => {
  const url = `http://${env.HOST}:${env.PORT}`;
  console.log(`Cortex ${url} mode=${env.CORTEX_MODE} providers=${providerSummary(env)}`);
});
