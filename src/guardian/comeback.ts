/** Remembers how starting the bot again is going, so that it is neither started twice nor waited for forever. */
export class Comeback {
  private lastStart = -Infinity;
  private expected = false;

  constructor(private readonly gapMs: number, private readonly patienceMs: number) {}

  /** A start was made and nobody has seen the bot since. */
  get awaited(): boolean {
    return this.expected;
  }

  started(now: number): void {
    this.lastStart = now;
    this.expected = true;
  }

  over(): void {
    this.expected = false;
  }

  tooLate(now: number): boolean {
    return now - this.lastStart > this.patienceMs;
  }

  mayStart(now: number): boolean {
    return now - this.lastStart > this.gapMs;
  }
}
