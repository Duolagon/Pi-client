import { multiResources, type MultiCatalog, type MultiResource } from "./multi-profiles.ts";

/** One desktop-wide scan per catalog scope. Polling or reopening settings shares the work. */
export class MultiScan {
	private current?: {
		scope: string;
		at: number;
		ready: Promise<MultiCatalog>;
		progress: { total: number; checked: number; running: boolean };
	};
	private readonly lifetime = new AbortController();

	async catalog(
		scope: string,
		refresh: boolean,
		discover: () => Promise<MultiCatalog>,
		check: (resource: MultiResource, signal: AbortSignal) => Promise<unknown>,
		evidence: () => MultiCatalog["observations"],
	) {
		let job = this.current;
		if (!job || job.scope !== scope || (!job.progress.running && (refresh || Date.now() - job.at > 30_000))) {
			job = { scope, at: Date.now(), progress: { total: 0, checked: 0, running: true }, ready: discover() };
			this.current = job;
			const started = job;
			void job.ready
				.then(async (catalog) => {
					const rows = multiResources({ ...catalog, observations: evidence() });
					const pending = rows.filter((row) => row.access === "listed");
					started.progress.total = rows.length;
					started.progress.checked = rows.length - pending.length;
					const worker = async () => {
						while (!this.lifetime.signal.aborted && this.current === started) {
							const row = pending.shift();
							if (!row) break;
							try {
								await check(row, this.lifetime.signal);
							} catch {
								/* A failed route must not stop the remaining queue. */
							} finally {
								started.progress.checked++;
							}
						}
					};
					await Promise.allSettled([worker(), worker()]);
				})
				.catch(() => {
					if (this.current === started) this.current = undefined;
				})
				.finally(() => {
					started.progress.running = false;
					started.at = Date.now();
				});
		}
		const catalog = await job.ready;
		return { ...catalog, observations: evidence(), scan: { ...job.progress } };
	}

	invalidate() {
		this.current = undefined;
	}
	close() {
		this.lifetime.abort();
		this.invalidate();
	}
}
