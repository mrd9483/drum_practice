import { parseHistory, type HistoryEntry } from '../history';
import { parsePlans, type LessonPlan } from '../plans';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Calls the API Function with the signed-in user's bearer token. Responses are re-validated like local storage. */
export class CloudApi {
  constructor(
    private readonly baseUrl: string,
    private readonly getToken: () => Promise<string | null>,
  ) {}

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const token = await this.getToken();
    if (!token) throw new ApiError(401, 'Not signed in');
    const res = await fetch(new URL(path, this.baseUrl), {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new ApiError(res.status, await res.text());
    return res;
  }

  /** Every session of the user, newest first, without per-hit data. */
  async listSessions(): Promise<HistoryEntry[]> {
    return parseHistory(await (await this.request('sessions')).text());
  }

  /** One session with its per-hit data, or null if the server copy is malformed. */
  async getSession(id: string): Promise<HistoryEntry | null> {
    const res = await this.request(`sessions/${encodeURIComponent(id)}`);
    return parseHistory(`[${await res.text()}]`)[0] ?? null;
  }

  async putSession(entry: HistoryEntry & { id: string }): Promise<void> {
    await this.request(`sessions/${encodeURIComponent(entry.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entry),
    });
  }

  /** Deleting a session the account doesn't have is a no-op. */
  async deleteSession(id: string): Promise<void> {
    await this.request(`sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async deleteAll(): Promise<void> {
    await this.request('sessions', { method: 'DELETE' });
  }

  /** Every lesson plan of the user; malformed ones are dropped. */
  async listPlans(): Promise<LessonPlan[]> {
    return parsePlans(await (await this.request('plans')).text());
  }

  /** Creates or replaces a plan; an older copy than the account's is ignored by the server. */
  async putPlan(plan: LessonPlan): Promise<void> {
    await this.request(`plans/${encodeURIComponent(plan.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(plan),
    });
  }

  /** Deleting a plan the account doesn't have is a no-op. */
  async deletePlan(id: string): Promise<void> {
    await this.request(`plans/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }
}
