// Setup for every test file (vitest.config.ts setupFiles).
//
// Vitest's worker answers the main process over an RPC with a fixed 60 s limit, and the answer is read only when the
// worker's event loop reaches its I/O phase. Tests on in-process fakes can run for a long time on microtasks alone, so
// the loop is turned after every test through two immediates (from node:timers, so fake timers cannot stall it).
import { setImmediate as realSetImmediate } from "node:timers";
import { afterEach } from "vitest";

const immediate = (): Promise<void> => new Promise((resolve) => realSetImmediate(resolve));

afterEach(async () => {
  await immediate();
  await immediate();
});
