// Reading a large project takes seconds to minutes. It happens here, so that the editor does not wait.
import { parentPort, workerData } from "node:worker_threads";
import { analyze, type Result } from "../src/analyze.ts";

/** What the worker tells while it reads, and once at the end. "same": nothing changed since the map that is there. */
export type Told = { done: number; all: number } | { result: Result; digest: string } | { same: true };

const { root, name, last } = workerData as { root: string; name: string; last: string | null };
const tell = (told: Told): void => parentPort!.postMessage(told);
let next = Date.now() + 1000; // a reading that is over within a second needs no numbers
let digest = "";
try {
  const result = analyze(root, name, true, (done, all) => { if (Date.now() >= next) { next = Date.now() + 250; tell({ done, all }); } }, [], (now) => { digest = now; if (now === last) throw new Error("same"); });
  tell({ result, digest });
} catch (error) {
  if (digest === "" || digest !== last) throw error;
  tell({ same: true }); // a file without PHP that is followed was saved, or one without a change
}
