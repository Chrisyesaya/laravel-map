// Reading a large project takes seconds to minutes. It happens here, so that the editor does not wait.
import { parentPort, workerData } from "node:worker_threads";
import { analyze, type Result } from "../src/analyze.ts";

/** What the worker tells while it reads, and once at the end. */
export type Told = { done: number; all: number } | { result: Result };

const { root, name } = workerData as { root: string; name: string };
const tell = (told: Told): void => parentPort!.postMessage(told);
let next = Date.now() + 1000; // a reading that is over within a second needs no numbers
tell({ result: analyze(root, name, true, (done, all) => { if (Date.now() >= next) { next = Date.now() + 250; tell({ done, all }); } }) });
