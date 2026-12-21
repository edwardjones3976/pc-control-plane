import assert from "node:assert/strict";
import { test } from "node:test";
import { labRestartAdapter } from "../server/system.js";

const id = "f8a80f06-0fad-4dd8-9314-e6e50c31dff3";
const capture = async () => ({ foreground: { pid: 42 } });

test("adapter restart targets one GUID and rejects concurrent and unconfirmed requests", async () => {
  const request = { id, confirmed: true };
  const events = [];
  const deps = {
    capture, audit: async (entry) => events.push(entry),
    run: async (script) => {
      assert.match(script, new RegExp(id));
      assert.match(script, /Restart-NetAdapter -InputObject/);
      return { ok: true, stdout: "RESTARTED\r\nLINK_UP" };
    },
    diagnose: async ({ dryRun }) => {
      assert.equal(dryRun, true);
      return { message: "Diagnosis complete." };
    }
  };
  assert.equal((await labRestartAdapter({ id }, deps)).ok, false);
  const pending = labRestartAdapter(request, deps);
  assert.equal((await labRestartAdapter(request, deps)).ok, false);
  assert.equal((await pending).linkUp, true);
  assert.equal(events.length, 2);
  for (const token of ["ADMIN_REQUIRED", "ADAPTER_UNAVAILABLE"]) {
    const result = await labRestartAdapter(request, { ...deps, run: async () => ({ ok: false, stdout: token }) });
    assert.equal(result.restarted, false);
  }
});
