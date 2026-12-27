import { parentPort, workerData } from "worker_threads";

import {
  startCatalogServer,
  type CatalogServerCall,
  type CatalogServerMessage,
  type CatalogServerSettings,
} from "./server";

// Runs only as the thread `startCatalogServerThread` starts
const port = parentPort!;
const say = (message: CatalogServerMessage) => port.postMessage(message);
let listening = false;
const fail = (error: Error) =>
  say({
    type: "error",
    message: error.message,
    code: (error as NodeJS.ErrnoException).code,
    listening,
  });

startCatalogServer(
  workerData as CatalogServerSettings,
  (error) => {
    if (listening) fail(error);
  },
  (isWorking) => say({ type: "working", isWorking }),
).then((handle) => {
  listening = true;
  port.on("message", async ({ method, args }: CatalogServerCall) => {
    if (method === "close") {
      await handle.close();
      // Nothing is left to answer, which ends the thread
      port.close();
      return;
    }
    (handle[method] as (...args: unknown[]) => void)(...args);
  });
  say({ type: "listening" });
}, fail);
