import { test } from "node:test";
import assert from "node:assert/strict";
import { createDeviceView, deviceMarkup } from "../public/devices.js";
const snapshot = {
  capturedAt: "2025-01-01T06:00:00Z", warnings: [],
  gpus: [{ name: "Adapter A", pci: "1", vendor: "0x1002", vram: 16 * 2 ** 30 },
    { name: "Adapter B", pci: "2", vram: 12 * 2 ** 30 }],
  disks: [0, 1, 2].map(number => ({number, name: "Test " + number})),
  volumes: [{root:"X:", disks:[0]}, {root:"Y:", disks:[1]}]
};
import { createInventoryReader } from "../server/device-inventory.js";

const now = Date.parse(snapshot.capturedAt);

test("inventory starts empty and follows local readings", () => {
  assert.match(deviceMarkup(null, {}, false), /Waiting/);
  const html = deviceMarkup(snapshot, {}, false, now);
  assert.match(html, /Adapter A/);
  assert.match(html, /16 GB VRAM/);
  assert.match(html, /Adapter B/);
  assert.match(html, /12 GB VRAM/);
  assert.match(html, /X:/);
  assert.match(html, /Y:/);
  assert.match(html, /Disk 2/);
});

test("never borrow another card's memory or temperatures", () => {
  const report = structuredClone(snapshot);
  const amd = report.gpus.find(g => g.vendor === "0x1002");
  amd.used = amd.load = null;
  const html = deviceMarkup(report, { gpu: {name:"Adapter B", temperatureC:42,
    memoryUsedMB:1024, memoryTotalMB:12227, utilizationPct:12} }, true, now);
  const row = html.split("Adapter A")[1].split("</article>")[0];
  assert.match(row, /Usage unavailable/);
  assert.doesNotMatch(row, /42 °C|Live · NVIDIA/);
  assert.match(html, /42 °C/);
});

test("duplicate models, missing mounts, unmounted disks, unsafe labels and stale data", () => {
  const report = structuredClone(snapshot);
  report.gpus = [report.gpus[0], report.gpus[0]];
  report.volumes.pop();
  report.disks[2].name = "<drive>";
  const html = deviceMarkup(report, {}, false, now + 61000, snapshot);
  assert.match(html, /Disk 2/);
  assert.match(html, /Y: unavailable/);
  assert.match(html, /&lt;drive&gt;/);
  assert.doesNotMatch(html, /<drive>|Windows sample/);
  assert.match(html, /missing from sample/);
});

test("live reads are single-flight, cached and recover after a bad sample", async () => {
  let calls = 0, t = now;
  const read = createInventoryReader(async () => ++calls === 1 ? {} : snapshot, () => t);
  assert.equal(read(), read());
  await assert.rejects(read(), /Incomplete/);
  await assert.rejects(read());
  t += 30000;
  assert.equal(await read(), snapshot);
  assert.equal(calls, 2);
});

test("only an updated connected engine is queried and a failed refresh is clearly dated", async () => {
  let calls = 0, t = now, html;
  const view = createDeviceView(async url => {
    assert.equal(url, "/api/devices");
    if (++calls > 1) throw new Error("offline");
    return { inventory: snapshot };
  }, markup => { html = markup; }, () => t);
  await view({}, true);
  const status = { hardwareProfile: { deviceInventory: true } };
  await view(status, false);
  assert.equal(calls, 0);
  await Promise.all([view(status, true, false), view(status, true, false)]);
  assert.equal(calls, 1);
  assert.match(html, /Windows sample/);
  t += 31000;
  await view(status, true);
  assert.match(html, /Recorded/);
  assert.doesNotMatch(html, /Windows sample/);
});
