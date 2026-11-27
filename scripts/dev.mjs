import { spawn } from "node:child_process";
import { createRequire } from "node:module";

// node --watch restarts in a loop here: macOS reports the server directory as
// changed even when the file contents do not. tsx watch ignores those events.
// .env is loaded in this process and inherited by the server.
const require = createRequire(import.meta.url);
const tsxCli = require.resolve("tsx/cli");

const child = spawn(
  process.execPath,
  [
    "--env-file-if-exists=.env",
    "--disable-warning=ExperimentalWarning",
    tsxCli,
    "watch",
    "--clear-screen=false",
    "src/server/index.ts",
  ],
  { stdio: "inherit" },
);

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    child.kill(signal);
  });
}

child.on("exit", (code) => {
  process.exit(code ?? 0);
});
