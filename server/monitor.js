// This entry point cannot start the observer or the control engine.
process.env.PC_CONTROL_MONITOR_ONLY = "1";
process.env.PC_CONTROL_HOST = "127.0.0.1";
const { createServer, listenWithRetry } = await import("./index.js");
const { monitorOnly } = await import("./config.js");
if (!monitorOnly) throw new Error("Monitor isolation required.");
const { acquireSingleInstanceLock, releaseSingleInstanceLock } = await import("./lock.js");
const lock = await acquireSingleInstanceLock();
if (!lock.ok) throw new Error(lock.message);
try {
  const server = await createServer();
  await listenWithRetry(server, { bindHost: "127.0.0.1" });
  console.log("Monitoring at http://127.0.0.1:" + server.address().port);
  await new Promise(resolve => {
    const stop = () => { server.close(resolve); server.closeAllConnections(); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
} finally {
  await releaseSingleInstanceLock();
}
