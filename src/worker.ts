// The background work, in this same process: Postgres is the queue, so nothing is lost when
// the process stops halfway.
import { log } from "./log.ts";
import { downloadNextMedia } from "./media.ts";
import { connectNumbers } from "./numbers.ts";
import { deleteOldEvents } from "./store.ts";
import { processNextEvent } from "./webhook.ts";

const POLL_MS = 5_000;
const UPKEEP_MS = 5 * 60_000;

interface Loop {
  /** Something may be waiting: look now instead of at the next poll. */
  wake: () => void;
  /** Resolves once the step under way has finished. */
  stop: () => Promise<void>;
}

/** Repeats `step` while it finds work, then waits for a wake or the next poll. */
function loop(name: string, step: () => Promise<boolean>): Loop {
  let stopping = false;
  let woken = false;
  let endWait = () => {};
  const wait = () =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, POLL_MS);
      endWait = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  const finished = (async () => {
    while (!stopping) {
      woken = false;
      try {
        if (await step()) continue;
      } catch (error) {
        log.error(`[worker] ${name} failed`, error);
      }
      if (!woken) await wait();
    }
  })();
  const wake = () => {
    woken = true;
    endWait();
  };
  return {
    wake,
    stop: () => {
      stopping = true;
      wake();
      return finished;
    },
  };
}

export function startWorker() {
  const media = loop("media", downloadNextMedia);
  const events = loop("webhooks", async () => {
    const found = await processNextEvent();
    if (found) media.wake();
    return found;
  });
  const upkeep = setInterval(() => {
    connectNumbers({ onlyMissing: true })
      .then(deleteOldEvents)
      .catch((error: unknown) => log.error("[worker] upkeep failed", error));
  }, UPKEEP_MS);
  return {
    wake: events.wake,
    async stop() {
      clearInterval(upkeep);
      await Promise.all([events.stop(), media.stop()]);
    },
  };
}
