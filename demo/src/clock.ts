declare const __START__: number

export const START = __START__

const RealDate = Date
const drift = START - RealDate.now()

class DemoDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(RealDate.now() + drift)
    else super(...(args as [number]))
  }

  static override now() {
    return RealDate.now() + drift
  }
}

globalThis.Date = DemoDate as DateConstructor
