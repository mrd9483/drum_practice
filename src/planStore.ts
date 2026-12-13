import type { CloudSync } from './cloud/sync';
import { mergePlans, parsePlan, parsePlans, type LessonPlan } from './plans';
import { readKey, writeKey } from './storage';

const PLANS_KEY = 'metro-practice.plans.v1';
/** Ids of plans saved on this device whose latest version the account doesn't have yet. */
const PENDING_KEY = 'metro-practice.plans-pending.v1';

function parseIds(raw: string | null): string[] {
  try {
    const data: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(data) ? data.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * The lesson plans: saved locally first, then uploaded when signed in. A plan saved while
 * signed out or whose upload failed stays pending (persisted) and is uploaded by the next
 * `refresh()`. A synced plan missing from the account was deleted on another device and is
 * dropped by `refresh()`. `onChange` receives the list (sorted by name) after every change.
 */
export class PlanStore {
  private list: LessonPlan[];
  private readonly pending: Set<string>;
  /** Plans deleted on this page, kept out of a plan list fetched before the delete landed. */
  private readonly deleted = new Set<string>();
  private running: Promise<void> | null = null;

  constructor(
    private readonly sync: CloudSync,
    private readonly onChange: (plans: LessonPlan[]) => void,
  ) {
    this.list = parsePlans(readKey(PLANS_KEY));
    this.pending = new Set(parseIds(readKey(PENDING_KEY)).filter((id) => this.list.some((p) => p.id === id)));
  }

  /** Every plan, sorted by name. Treat as read-only; changes go through save / remove. */
  get plans(): LessonPlan[] {
    return this.list;
  }

  /**
   * Stores `plan` (stamped with the current time) locally, then uploads it when signed in;
   * a failed upload is retried by the next refresh. Rejects only for an invalid plan.
   */
  async save(plan: LessonPlan): Promise<void> {
    const next = parsePlan({ ...plan, updatedAt: new Date().toISOString() });
    if (!next) throw new Error('Invalid lesson plan');
    this.deleted.delete(next.id);
    this.setPending(next.id, true);
    this.setPlans(mergePlans([next], this.list.filter((p) => p.id !== next.id)));
    if (this.sync.signedIn) await this.upload(next);
  }

  /**
   * Deletes a plan. Signed in, the account copy goes first and a failure throws, leaving the
   * plan in place; signed out, only the local copy is removed.
   */
  async remove(id: string): Promise<void> {
    this.deleted.add(id);
    try {
      await this.sync.deletePlan(id);
    } catch (err) {
      this.deleted.delete(id);
      throw err;
    }
    this.setPending(id, false);
    this.setPlans(this.list.filter((p) => p.id !== id));
  }

  /** When signed in: uploads pending plans, then merges in the account's plans; one run at a time. */
  refresh(): Promise<void> {
    if (!this.sync.signedIn) return Promise.resolve();
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<void> {
    for (const id of [...this.pending]) {
      const plan = this.list.find((p) => p.id === id);
      if (plan) await this.upload(plan);
      else this.setPending(id, false);
    }
    const cloud = await this.sync.fetchPlans();
    if (!cloud) return;
    const cloudIds = new Set(cloud.map((p) => p.id));
    this.setPlans(
      mergePlans(
        cloud.filter((p) => !this.deleted.has(p.id)),
        this.list.filter((p) => cloudIds.has(p.id) || this.pending.has(p.id)),
      ),
    );
  }

  /** Uploads `plan`; it stops being pending only if it is still the stored version afterwards. */
  private async upload(plan: LessonPlan): Promise<void> {
    try {
      await this.sync.putPlan(plan);
    } catch (err) {
      console.warn('Lesson plan upload failed; will retry', plan.id, err);
      return;
    }
    if (this.list.some((p) => p === plan)) this.setPending(plan.id, false);
  }

  private setPending(id: string, pending: boolean): void {
    if (this.pending.has(id) === pending) return;
    if (pending) this.pending.add(id);
    else this.pending.delete(id);
    writeKey(PENDING_KEY, JSON.stringify([...this.pending]));
  }

  private setPlans(plans: LessonPlan[]): void {
    this.list = plans;
    writeKey(PLANS_KEY, JSON.stringify(plans));
    this.onChange(plans);
  }
}
