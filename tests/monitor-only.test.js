import assert from "node:assert/strict";
import { test } from "node:test";

test("monitor mode serves the dashboard and rejects control requests", async t => {
  process.env.PC_CONTROL_MONITOR_ONLY = "1";
  process.env.PCP_PYTHON = "invalid"; // Never invoke Windows inventory in isolated tests.
  const { createServer } = await import("../server/index.js");
  const server = await createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const home = await fetch(origin);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /PC Control Plane/);
  const lab = await (await fetch(origin + "/lab")).text();
  for (const [, file] of lab.matchAll(/from "(\.\/[^"]+)"/g)) {
    assert.equal((await fetch(new URL(file, origin))).status, 200, file);
  }
  for (const route of ["/comfort", "/comfort.html", "/api/desktop-comfort"]) {
    assert.equal((await fetch(origin + route)).status, 404, route);
  }
  assert.equal((await fetch(origin + "/api/devices")).status, 503);
  const blocked = await fetch(origin + "/api/modes", {
    method: "POST", headers: { Origin: origin, "sec-fetch-site": "same-origin", "Content-Type": "application/json" }, body: "{}"
  });
  assert.equal(blocked.status, 503);
  assert.match((await blocked.json()).message, /Monitoring only/);
  assert.equal((await fetch(origin + "/api/lab/mouse")).status, 503);
  assert.equal((await fetch(origin + "/api/modes")).status, 200);
});
