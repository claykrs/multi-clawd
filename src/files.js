// Small files that several processes read and write at once (task records,
// the handoff note, the registry). On Windows, replacing a file fails for a
// moment while another process has it open, so these retry briefly.
import fs from "node:fs";

const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function retry(fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      return fn();
    } catch (error) {
      if (!BUSY.has(error.code) || attempt >= 40) throw error;
      pause(25);
    }
  }
}

// Write `text` to `file` all at once: readers see the old file or the new one.
export function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  retry(() => fs.renameSync(tmp, file));
}

export const readShared = (file) => retry(() => fs.readFileSync(file, "utf8"));
