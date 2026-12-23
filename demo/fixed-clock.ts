const RealDate = Date
const drift = RealDate.parse(process.env.DEMO_CLOCK!) - RealDate.now()

globalThis.Date = class extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(RealDate.now() + drift)
    else super(...(args as [number]))
  }

  static override now() {
    return RealDate.now() + drift
  }
} as DateConstructor
