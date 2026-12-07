import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

export type WheelEvent = { direction: "up" | "down"; x: number; y: number };

// SGR mouse report: ESC [ < button ; x ; y (M press | m release)
// biome-ignore lint/suspicious/noControlCharactersInRegex: ESC is what a terminal mouse report starts with
const SGR_MOUSE = /\x1b\[<(\d+);(\d+);(\d+)([mM])/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: a report cut off after its ESC
const PARTIAL_TAIL = /\x1b(\[(<[\d;]*)?)?$/;

const ENABLE = "\x1b[?1000h\x1b[?1006h";
const DISABLE = "\x1b[?1000l\x1b[?1006l";

export type ExtractMouseReturnType = { rest: string; carry: string; wheel: WheelEvent[] };

/**
 * Splits mouse reports out of a stdin chunk. A report cut off at the end of
 * the chunk is returned as `carry` to be prefixed to the next one.
 */
export const extractMouse = (carry: string, chunk: string): ExtractMouseReturnType => {
  let text = carry + chunk;
  let nextCarry = "";
  const tail = PARTIAL_TAIL.exec(text);
  if (tail?.[0].startsWith("\x1b[<")) {
    nextCarry = tail[0];
    text = text.slice(0, -tail[0].length);
  }
  const events: WheelEvent[] = [];
  const rest = text.replace(SGR_MOUSE, (_, button: string, x: string, y: string, kind: string) => {
    const b = Number(button);
    if (kind === "M" && (b === 64 || b === 65)) {
      events.push({ direction: b === 64 ? "up" : "down", x: Number(x), y: Number(y) });
    }
    return "";
  });
  return { rest, carry: nextCarry, wheel: events };
};

export type MouseInput = {
  /** Hand this to Ink as `stdin`: real input minus the mouse reports. */
  stdin: NodeJS.ReadStream;
  wheel: EventEmitter<{ wheel: [WheelEvent] }>;
  /** Stop reading stdin and turn mouse reports off (while a child owns the terminal). */
  pause: () => void;
  resume: () => void;
  dispose: () => void;
};

/**
 * Ink discards mouse reports before `useInput`, so they are taken out of the
 * stream here and re-emitted as wheel events; everything else passes through.
 */
export const createMouseInput = (): MouseInput => {
  const source = process.stdin;
  const pass = new PassThrough() as PassThrough & Partial<NodeJS.ReadStream>;
  const wheel = new EventEmitter<{ wheel: [WheelEvent] }>();
  let carry = "";

  Object.assign(pass, {
    isTTY: source.isTTY,
    setRawMode: (mode: boolean) => {
      source.setRawMode?.(mode);
      return pass;
    },
    ref: () => {
      source.ref();
      return pass;
    },
    unref: () => {
      source.unref();
      return pass;
    },
  });

  const onData = (chunk: Buffer): void => {
    const parsed = extractMouse(carry, chunk.toString("utf8"));
    carry = parsed.carry;
    for (const event of parsed.wheel) wheel.emit("wheel", event);
    if (parsed.rest) pass.write(parsed.rest);
  };

  source.on("data", onData);
  process.stdout.write(ENABLE);
  const restore = (): void => {
    process.stdout.write(DISABLE);
  };
  process.once("exit", restore);

  return {
    stdin: pass as unknown as NodeJS.ReadStream,
    wheel,
    pause: () => {
      source.off("data", onData);
      source.pause();
      restore();
    },
    resume: () => {
      source.on("data", onData);
      source.resume();
      process.stdout.write(ENABLE);
    },
    dispose: () => {
      source.off("data", onData);
      process.off("exit", restore);
      restore();
      source.pause();
    },
  };
};
