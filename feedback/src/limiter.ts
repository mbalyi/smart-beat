// Counts the reports: a few per address in ten minutes, and a total per day.

export const PER_ADDRESS = 3;
export const WINDOW_MS = 10 * 60_000;
export const PER_DAY = 50;

const day = (now: number) => new Date(now).toISOString().slice(0, 10);

/** The address is only kept hashed (with the day), and only for the window. */
async function addressKey(address: string, now: number): Promise<string> {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${day(now)}|${address}`),
  );
  return `ip:${[...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export class Limiter {
  constructor(private readonly state: DurableObjectState) {}

  /** `POST` with the address as its body; 200 when one more report is allowed, else 429. */
  async fetch(request: Request): Promise<Response> {
    const now = Date.now();
    const storage = this.state.storage;
    const key = await addressKey(await request.text(), now);
    const today = `day:${day(now)}`;
    const recent = ((await storage.get<number[]>(key)) ?? []).filter((at) => now - at < WINDOW_MS);
    const total = (await storage.get<number>(today)) ?? 0;
    if (recent.length >= PER_ADDRESS || total >= PER_DAY)
      return new Response(null, { status: 429 });
    await storage.put(key, [...recent, now]);
    await storage.put(today, total + 1);
    if ((await storage.getAlarm()) === null) await storage.setAlarm(now + WINDOW_MS);
    return new Response(null, { status: 200 });
  }

  /** Forgets the addresses whose window is over, and the days gone by. */
  async alarm(): Promise<void> {
    const now = Date.now();
    const storage = this.state.storage;
    let left = 0;
    for (const [key, value] of await storage.list<number[] | number>()) {
      const over = Array.isArray(value)
        ? value.every((at) => now - at >= WINDOW_MS)
        : key !== `day:${day(now)}`;
      if (over) await storage.delete(key);
      else if (Array.isArray(value)) left += 1;
    }
    if (left > 0) await storage.setAlarm(now + WINDOW_MS);
  }
}
