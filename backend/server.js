import { execFile } from "node:child_process";
import { loadServerEnvironment } from "../scripts/lib/environment.cjs";
import { createApp } from "./app.js";
import { readConfig, testConfig } from "./config.js";

const { config, port, host } = process.argv.includes("--homologacao")
  ? testConfig()
  : readConfig(loadServerEnvironment());
const server = createApp(config).listen(port, host, () => {
  const address = "http://" + host + ":" + port + "/";
  console.log("Cimento & Cia disponível em " + address);
  if (process.platform === "win32" && host === "127.0.0.1" && process.argv.includes("--abrir")) {
    execFile("cmd.exe", ["/d", "/c", "start", "", address], { windowsHide: true }, (error) => {
      if (error) console.error("Abra " + address + " no navegador.");
    });
  }
});
server.on("error", (error) => {
  console.error(
    error.code === "EADDRINUSE"
      ? "A porta " + port + " já está em uso."
      : "Não foi possível iniciar o servidor.",
  );
  process.exitCode = 1;
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    server.close();
    setTimeout(() => server.closeAllConnections(), 15000).unref();
  });
}
