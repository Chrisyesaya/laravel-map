// Reading a large project takes seconds. It happens here, so that the editor does not wait.
import { parentPort, workerData } from "node:worker_threads";
import { analyze } from "../src/analyze.ts";

const { root, name } = workerData as { root: string; name: string };
parentPort!.postMessage(analyze(root, name));
