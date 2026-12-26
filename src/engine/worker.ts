import type { Project } from "../model";
import { autoSchedule } from "./schedule";
import { findSwapChains } from "./swap";

type WorkerMsg =
  | { type: "bench"; iterations?: number }
  | { type: "schedule"; project: Project; budgetMs?: number; revision: number }
  | { type: "swaps"; project: Project; lessonId: number; maxDepth?: number; revision: number };

self.onmessage = (ev: MessageEvent<WorkerMsg>) => {
  const msg = ev.data;
  if (msg.type === "bench") {
    const iterations = msg.iterations ?? 200_000;
    const words = 2;
    const busy = new Uint32Array(120 * words);
    const t0 = performance.now();
    let hits = 0;
    for (let i = 0; i < iterations; i++) {
      const r = i % 120;
      const slot = i % 35;
      const idx = r * words + (slot >>> 5);
      const bit = 1 << (slot & 31);
      if ((busy[idx]! & bit) === 0) {
        busy[idx] |= bit;
        hits++;
      } else {
        busy[idx] &= ~bit;
      }
    }
    const ms = Math.round((performance.now() - t0) * 100) / 100;
    self.postMessage({ type: "bench-result", iterations, hits, ms });
  } else if (msg.type === "schedule") {
    const result = autoSchedule(msg.project, msg.budgetMs ?? 2000);
    self.postMessage({ type: "schedule-result", revision: msg.revision, result });
  } else if (msg.type === "swaps") {
    const chains = findSwapChains(msg.project, msg.lessonId, msg.maxDepth ?? 5);
    self.postMessage({ type: "swaps-result", revision: msg.revision, lessonId: msg.lessonId, chains });
  }
};
