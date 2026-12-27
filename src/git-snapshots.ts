import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import {
	chmod,
	lstat,
	mkdir,
	mkdtemp,
	open,
	readFile,
	readdir,
	readlink,
	realpath,
	rename,
	rm,
	rmdir,
	symlink,
	unlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type {
	GitCheckpoint,
	GitCheckpointDiff,
	GitRestoreConflict,
	GitRestoreResult,
	GitSnapshotChange,
} from "./git-types.ts";
import type { GrailEvidenceSource } from "./shared.ts";

const exec = promisify(execFile);
export const MAX_CHECKPOINT_FILE_BYTES = 64 * 1024 * 1024;
const maxSnapshotBytes = 512 * 1024 * 1024;
const maxEntries = 50000;
/** Scan-local proof of a negative .git lookup, never reused by transfer/restore. */
type PlainDirectories = Map<string, BigIntStats>;
/** Rolling history per project, in addition to retained external task endpoints; older ones are pruned at seal time. */
const maxManifestsPerProject = 30;
/** A blob must be unreferenced and at least this old before garbage collection. */
const blobGraceMs = 60 * 60 * 1000;
type Entry =
	| { kind: "missing" }
	| { kind: "directory"; mode: number }
	| { kind: "excluded" }
	| { kind: "file" | "symlink"; mode: number; hash: string; size: number; binary: boolean };
interface Manifest {
	/** External task turn, independent of the display label (which can be truncated). */
	taskTurn?: number;
	/** User-discarded paths in this sealed task result. The historical turn stays immutable. */
	discardedTaskPaths?: string[];
	version: 1;
	checkpoint: GitCheckpoint;
	before: Record<string, Entry>;
	after?: Record<string, Entry>;
}
function externalTurn(manifest: Manifest): number | undefined {
	// Older clients only recorded the turn in the checkpoint label.
	const legacy = / · 第 ([1-9]\d*) 轮$/.exec(manifest.checkpoint.label);
	return manifest.taskTurn ?? (legacy ? Number(legacy[1]) : undefined);
}

type SealedCheckpoint = Manifest & { after: NonNullable<Manifest["after"]> };
interface ReviewDirectories {
	selected: string;
	objective?: string;
}
type ObjectiveSource = { repository: string; project: string; testedTree: string; projectPath: string } | { reason: string };
const missing: Entry = { kind: "missing" };
const excluded: Entry = { kind: "excluded" };

function sourceFingerprint(entries: Record<string, Entry>): string {
	const hash = createHash("sha256");
	for (const path of Object.keys(entries).sort()) {
		const entry = entries[path];
		if (entry.kind !== "missing") hash.update(JSON.stringify([path, entry]) + "\n");
	}
	return hash.digest("hex");
}

/** Persist worktree snapshots without changing the Git index, HEAD, or stash. */
export class GitSnapshots {
	private dataDir: string;
	private operations = new Map<string, Promise<void>>();

	private readonly retainTask?: (id: string) => boolean;

	private readonly retainWish?: (id: string) => Promise<{ since: number; baselineId?: string } | undefined>;

	constructor(dataDir: string, retainTask?: (id: string) => boolean, retainWish?: GitSnapshots["retainWish"]) {
		this.retainWish = retainWish;
		this.retainTask = retainTask;
		this.dataDir = resolve(dataDir, "git-snapshots");
	}

	/** Capture all tracked and nonignored untracked paths before a task starts. */
	async begin(project: string, conversationId: string, label = "任务前快照", discardPath?: string, taskTurn?: number): Promise<GitCheckpoint> {
		if (discardPath !== undefined) checkPath(discardPath);
		const root = await this.projectRoot(project);
		return this.serialize(root, async () => {
			const createdAt = Date.now();
			const beforeHead = await this.head(root);
			const before = discardPath === undefined
				? await this.capture(root)
				: await this.capturePaths(root, new Set([discardPath, ...parents(discardPath)]));
			if (discardPath !== undefined && (!before[discardPath] || ["excluded", "directory"].includes(before[discardPath].kind)))
				throw new Error("无法为这个文件保存撤销检查点。请先备份修改。");
			const checkpoint: GitCheckpoint = {
				id: randomUUID(),
				project: root,
				conversationId,
				label: label.trim().slice(0, 160) || "任务前快照",
				kind: discardPath === undefined ? undefined : "discard-undo",
				createdAt,
				status: "pending",
				beforeHead,
				changes: [],
				restoredPaths: [],
			};
			checkpoint.excludedFiles = excludedPaths(before).size || undefined;
			await this.save({ version: 1, checkpoint, before, taskTurn });
			return structuredClone(checkpoint);
		});
	}

	/** Seal the after-state; subsequent changes are treated as external edits during restore. */
	async finish(project: string, id: string, options?: { conversationId?: string; userEntryId?: string; lastUserEntryId?: string }): Promise<GitCheckpoint> {
		const root = await this.projectRoot(project);
		return this.serialize(root, async () => {
			const manifest = await this.load(root, id, options?.conversationId);
			if (manifest.after) return structuredClone(manifest.checkpoint);
			const paths = Object.keys(manifest.before);
			manifest.after = manifest.checkpoint.kind === "discard-undo"
				? await this.capturePaths(root, new Set(paths))
				: await this.capture(root, paths);
			manifest.checkpoint.userEntryId = options?.userEntryId;
			if (options?.lastUserEntryId) manifest.checkpoint.lastUserEntryId = options.lastUserEntryId;
			manifest.checkpoint.finishedAt = Date.now();
			manifest.checkpoint.afterHead = await this.head(root);
			const excluded = excludedPaths(manifest.before, manifest.after);
			manifest.checkpoint.excludedFiles = excluded.size || undefined;
			manifest.checkpoint.changes = changes(manifest.before, manifest.after, excluded);
			manifest.checkpoint.status = "ready";
			await this.save(manifest);
			await this.pruneLocked(root);
			return structuredClone(manifest.checkpoint);
		});
	}

	/** Remove a backup for an operation refused before it touched the worktree. */
	async abandonDiscard(project: string, id: string, conversationId: string): Promise<void> {
		const root = await this.queryRoot(project);
		await this.serialize(root, async () => {
			const { checkpoint, after } = await this.load(root, id, conversationId);
			if (checkpoint.kind === "discard-undo" && !after)
				await unlink(join(this.directory(root), `${id}.json`));
		});
	}

	/** A queued wakeup may be deferred or already delivered and never start a turn. */
	async abandonPending(project: string, id: string, conversationId: string): Promise<void> {
		const root = await this.queryRoot(project);
		await this.serialize(root, async () => {
			const manifest = await this.load(root, id, conversationId);
			if (!manifest.after && manifest.checkpoint.kind === undefined)
				await unlink(join(this.directory(root), `${id}.json`));
		});
	}

	/**
	 * Drop sealed checkpoints beyond the per-project cap, then delete blobs no
	 * manifest references anywhere. Call only while serialized on `root`. Pending
	 * snapshots stay: they either seal soon or are removed by abandonPending.
	 */
	private async pruneLocked(root: string): Promise<void> {
		const ids = await this.checkpointIds(root);
		const manifests: Manifest[] = [];
		for (const id of ids) {
			const manifest = await this.load(root, id).catch(() => undefined);
			if (manifest) manifests.push(manifest);
		}
		const sealed = manifests.filter((manifest) => manifest.after)
			.sort((a, b) => b.checkpoint.createdAt - a.checkpoint.createdAt);
		if (sealed.length <= maxManifestsPerProject) return;
		// A task can be continued after other conversations fill the rolling history.
		// Preserve both its original baseline and the latest reviewable result.
		const endpoints = new Map<string, { first: Manifest; last: Manifest }>();
		for (const item of sealed) {
			const { conversationId, kind } = item.checkpoint;
			if (kind || (this.retainTask ? !this.retainTask(conversationId) : !externalTurn(item))) continue;
			const pair = endpoints.get(conversationId);
			if (!pair) endpoints.set(conversationId, { first: item, last: item });
			else pair.first = item;
		}
		// One active baseline may outlive the rolling window. During migration keep the
		// earliest anchored turn until the conversation has recorded its durable ID.
		const retained = new Set<string>();
		if (this.retainWish) {
			const overflow = new Set(sealed.slice(maxManifestsPerProject).map(item => item.checkpoint.conversationId));
			for (const id of overflow) {
				const scope = await this.retainWish(id).catch(() => ({ since: 0, baselineId: undefined }));
				if (!scope) continue;
				const first = scope.baselineId ?? sealed.findLast(({ checkpoint: cp }) =>
					cp.conversationId === id && cp.userEntryId && cp.createdAt >= scope.since)?.checkpoint.id;
				if (first) retained.add(first);
			}
		}
		const removable = sealed.slice(maxManifestsPerProject).filter(item => {
			if (retained.has(item.checkpoint.id)) return false;
			const pair = endpoints.get(item.checkpoint.conversationId);
			return item !== pair?.first && item !== pair?.last;
		});
		if (!removable.length) return;
		for (const manifest of removable)
			await unlink(join(this.directory(root), `${manifest.checkpoint.id}.json`)).catch(() => {});
		const referenced = new Set<string>();
		for (const dir of await readdir(this.dataDir).catch(() => [] as string[])) {
			if (dir === "blobs") continue;
			for (const name of await readdir(join(this.dataDir, dir)).catch(() => [] as string[])) {
				if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
				try {
					const manifest = JSON.parse(await readFile(join(this.dataDir, dir, name), "utf8")) as Manifest;
					for (const side of [manifest.before, manifest.after])
						for (const entry of Object.values(side ?? {}))
							if ((entry.kind === "file" || entry.kind === "symlink") && typeof entry.hash === "string")
								referenced.add(entry.hash);
				} catch {
					// An unreadable manifest does not reference anything; the age guard still applies.
				}
			}
		}
		const cutoff = Date.now() - blobGraceMs;
		for (const blob of await readdir(join(this.dataDir, "blobs")).catch(() => [] as string[])) {
			if (referenced.has(blob)) continue;
			const target = join(this.dataDir, "blobs", blob);
			const info = await lstat(target).catch(() => undefined);
			if (info?.isFile() && info.mtimeMs < cutoff) await unlink(target).catch(() => {});
		}
	}

	/** List durable checkpoints for this project, newest first. */
	async list(project: string, conversationId?: string): Promise<GitCheckpoint[]> {
		const root = await this.queryRoot(project);
		return this.serialize(root, async () => {
			const checkpoints: GitCheckpoint[] = [];
			for (const id of await this.checkpointIds(root)) {
				const { checkpoint } = await this.load(root, id);
				if (!conversationId || checkpoint.conversationId === conversationId) checkpoints.push(checkpoint);
			}
			return checkpoints.sort((a, b) => b.createdAt - a.createdAt);
		});
	}

	/** Return unified before/after differences, including binary and mode summaries. */
	async diff(project: string, id: string, path?: string, conversationId?: string, maxFiles?: number): Promise<GitCheckpointDiff> {
		const root = await this.queryRoot(project);
		return this.serialize(root, async () => {
			const manifest = await this.load(root, id, conversationId);
			if (!manifest.after) throw new Error("任务尚未结束，请先完成快照。");
			const sealed = { ...manifest, after: manifest.after };
			return this.diffCheckpoint(sealed, path, maxFiles);
		});
	}

	/** Return the net changes of an external task through a selected sealed turn. */
	async diffTaskChanges(project: string, id: string, taskId: string, path?: string, maxFiles?: number, includeText = true): Promise<GitCheckpointDiff> {
		const root = await this.queryRoot(project);
		return this.serialize(root, async () => {
			const manifest = await this.taskCheckpoint(root, id, taskId);
			const diff = await this.diffCheckpoint(manifest, path, maxFiles, includeText);
			if (path === undefined && !diff.excludedFiles && !diff.truncated && diff.files.length) {
				const hash = createHash("sha256");
				for (const file of diff.files) {
					hash.update(JSON.stringify([file.path, manifest.before[file.path] ?? missing, manifest.after[file.path] ?? missing]) + "\n");
				}
				diff.fingerprint = hash.digest("hex");
			}
			return diff;
		});
	}

	private async diffCheckpoint({ checkpoint, before, after }: SealedCheckpoint, path?: string, maxFiles?: number, includeText = true): Promise<GitCheckpointDiff> {
		if (path !== undefined) checkPath(path);
		const selected = path === undefined ? checkpoint.changes : checkpoint.changes.filter((item) => item.path === path);
		if (path !== undefined && !selected.length) throw new Error("此路径不在该快照的修改列表中。");
		const files: GitCheckpointDiff["files"] = [];
		for (const change of selected.slice(0, maxFiles ?? selected.length)) {
			const result = includeText
				? await this.fileDiff(change.path, before[change.path] ?? missing, after[change.path] ?? missing)
				: { diff: "", truncated: false };
			files.push({ ...change, ...result });
		}
		return {
			checkpointId: checkpoint.id,
			files,
			...(checkpoint.excludedFiles ? { excludedFiles: checkpoint.excludedFiles } : {}),
			...(files.length < selected.length ? { truncated: true } : {}),
		};
	}

	async worktreeFingerprint(project: string, id: string, conversationId: string): Promise<string> {
		const root = await this.queryRoot(project);
		return this.serialize(root, async () => {
			const manifest = await this.load(root, id, conversationId);
			const paths = await this.snapshotPaths(root, Object.keys(manifest.before));
			return sourceFingerprint(await this.capturePaths(root, paths, undefined, false));
		});
	}

	/** Check for an observable worktree change without saving blobs or computing a textual diff. */
	async hasWorktreeChanges(project: string, id: string, conversationId?: string, signal?: AbortSignal): Promise<boolean> {
		signal?.throwIfAborted();
		const root = await this.queryRoot(project);
		return this.serialize(root, async () => {
			signal?.throwIfAborted();
			const manifest = await this.load(root, id, conversationId);
			const paths = await this.snapshotPaths(root, Object.keys(manifest.before), signal);
			const excluded = excludedPaths(manifest.before);
			const plainDirectories: PlainDirectories = new Map();
			for (const path of paths) {
				signal?.throwIfAborted();
				const previous = manifest.before[path] ?? missing;
				if (previous.kind === "excluded" || parents(path).some((parent) => excluded.has(parent))) continue;
				if (path.includes("\\")) return true;
				const current = await this.inspect(root, path, false, MAX_CHECKPOINT_FILE_BYTES, signal, plainDirectories);
				// A newly excluded path means the review cannot judge the entire edit.
				if (current.kind === "excluded") return true;
				if (hasFileSide(previous.kind, current.kind) && !equal(previous, current)) return true;
			}
			return false;
		});
	}

	/** Differences from a checkpoint's before-state to the current worktree (spanning later checkpoints). */
	async diffToWorktree(
		project: string, id: string, review?: ReviewDirectories, signal?: AbortSignal,
	): Promise<GitCheckpointDiff & { objective?: ObjectiveSource; evidence?: GrailEvidenceSource }> {
		const root = await this.projectRoot(project, signal);
		return this.serialize(root, async () => {
			signal?.throwIfAborted();
			const manifest = await this.load(root, id);
			const revision = review ? await this.head(root, signal) : undefined;
			const current = await this.capture(root, Object.keys(manifest.before), signal);
			const files: GitCheckpointDiff["files"] = [];
			const excluded = excludedPaths(manifest.before, current);
			for (const change of changes(manifest.before, current, excluded)) {
				signal?.throwIfAborted();
				if (!hasFileSide(change.beforeKind, change.afterKind)) continue;
				const result = await this.fileDiff(change.path, manifest.before[change.path] ?? missing, current[change.path] ?? missing, signal);
				files.push({ ...change, ...result });
			}
			if (excluded.size) return { checkpointId: id, files, excludedFiles: excluded.size };
			if (!review || !files.length) return { checkpointId: id, files };
			await this.materializeEntries(root, review.selected, current, signal);
			const objective = review.objective ? await this.freezeObjectiveSource(root, review.objective, current, signal) : undefined;
			const evidence: GrailEvidenceSource = {
				checkpointId: id,
				baselineTree: sourceFingerprint(manifest.before),
				selectedTree: sourceFingerprint(current),
				revision,
				...(objective && "testedTree" in objective ? { testedTree: objective.testedTree, project: objective.projectPath } : {}),
			};
			return { checkpointId: id, files, objective, evidence };
		});
	}

	private async freezeObjectiveSource(
		project: string, target: string, selected: Record<string, Entry>, signal?: AbortSignal,
	): Promise<ObjectiveSource> {
		try {
			const { stdout } = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: project, timeout: 10000, signal });
			const repository = await realpath(stdout.replace(/\r?\n$/, ""));
			if (!inside(repository, project) || inside(repository, this.dataDir) || inside(repository, resolve(target)))
				return { reason: "无法安全保存整个 Git 工作区供客观检查使用。" };
			const prefix = relative(repository, project);
			let frozen = selected;
			if (prefix) {
				const sourcePaths = await this.snapshotPaths(repository, [], signal);
				const selectedPrefix = `${prefix.split(sep).join("/")}/`;
				for (const path of sourcePaths) if (path.startsWith(selectedPrefix)) sourcePaths.delete(path);
				// Files outside the selected checkpoint exist only for this objective run.
				const temporary = await mkdtemp(join(dirname(target), "objective-blobs-"));
				try {
					const siblings = new GitSnapshots(temporary);
					await mkdir(join(siblings.dataDir, "blobs"), { recursive: true, mode: 0o700 });
					const entries = await siblings.capturePaths(repository, sourcePaths, signal);
					if (Object.values(entries).some((entry) => entry.kind === "excluded"))
						return { reason: "部分工作区路径未纳入快照，无法完整执行客观检查。" };
					await siblings.materializeEntries(repository, target, entries, signal);
					frozen = entries;
				} finally {
					await rm(temporary, { recursive: true, force: true });
				}
				const rebased = Object.fromEntries(Object.entries(selected).map(([path, entry]) => [`${selectedPrefix}${path}`, entry]));
				await this.materializeEntries(repository, target, rebased, signal);
				Object.assign(frozen, rebased);
			} else {
				await this.materializeEntries(repository, target, selected, signal);
			}
			return { repository, project: join(target, prefix), testedTree: sourceFingerprint(frozen), projectPath: prefix.split(sep).join("/") || "." };
		} catch (error) {
			signal?.throwIfAborted();
			return { reason: `无法准备客观检查所需的工作区快照：${error instanceof Error ? error.message : String(error)}` };
		}
	}

	/** Write a checkpoint's before-state files into an empty directory outside the project (read-only copy). */
	async materializeBefore(project: string, id: string, target: string, signal?: AbortSignal): Promise<void> {
		const root = await this.projectRoot(project, signal);
		if (inside(root, resolve(target))) throw new Error("快照副本必须位于项目目录之外。");
		return this.serialize(root, async () => {
			signal?.throwIfAborted();
			const manifest = await this.load(root, id);
			await this.materializeEntries(root, target, manifest.before, signal);
		});
	}

	/** Rebuild the files from the sealed end of a turn, even if the live project has moved on. */
	async materializeAfter(project: string, id: string, conversationId: string, target: string, signal?: AbortSignal): Promise<string> {
		const root = await this.queryRoot(project);
		return this.serialize(root, async () => {
			const { after, checkpoint } = await this.load(root, id, conversationId);
			if (!after) throw new Error("该回复没有已封存的代码快照。");
			if (checkpoint.excludedFiles) throw new Error("部分路径未纳入代码快照，无法完整核验。");
			await this.materializeEntries(root, target, after, signal);
			return sourceFingerprint(after);
		});
	}

	private async materializeEntries(root: string, target: string, entries: Record<string, Entry>, signal?: AbortSignal): Promise<void> {
		if (inside(root, resolve(target))) throw new Error("快照副本必须位于项目目录之外。");
		for (const [path, entry] of Object.entries(entries).sort(([a], [b]) => a.localeCompare(b))) {
			signal?.throwIfAborted();
			if (entry.kind === "excluded") continue;
			const destination = join(target, path);
			if (entry.kind === "directory") await mkdir(destination, { recursive: true, mode: 0o700 });
			else if (entry.kind === "file") {
				await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
				await writeFile(destination, await this.bytes(entry), { flag: "wx", mode: 0o600 | (entry.mode & 0o100) });
			} else if (entry.kind === "symlink") {
				const link = (await this.bytes(entry)).toString();
				const linked = resolve(root, dirname(path), link);
				if (!inside(root, linked)) continue;
				await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
				await symlink(relative(dirname(destination), join(target, relative(root, linked))) || ".", destination);
			}
		}
	}

	/** Restore selected changed paths only if their current state still matches this checkpoint. */
	async restore(project: string, id: string, paths?: string[], conversationId?: string): Promise<GitRestoreResult> {
		const root = await this.projectRoot(project);
		return this.serialize(root, async () => {
			const manifest = await this.load(root, id, conversationId);
			if (!manifest.after) throw new Error("任务尚未结束，不能撤销未完成的快照。");
			const result = await this.transfer(root, manifest.checkpoint, manifest.after, manifest.before, paths);
			if (result.status === "conflict") return result;
			manifest.checkpoint.restoredPaths = [...new Set([...manifest.checkpoint.restoredPaths, ...result.restored, ...result.skipped])];
			manifest.checkpoint.status = manifest.checkpoint.changes.every((change) =>
				manifest.checkpoint.restoredPaths.includes(change.path),
			)
				? "restored"
				: manifest.checkpoint.restoredPaths.length
					? "partially-restored"
					: "ready";
			await this.save(manifest);
			return result;
		});
	}

	/** Apply an external task's net changes to a separate checkout after checking every destination. */
	async apply(source: string, target: string, id: string, conversationId: string, paths?: string[]): Promise<GitRestoreResult> {
		const [from, root] = await Promise.all([this.queryRoot(source), this.projectRoot(target)]);
		if (inside(from, root) || inside(root, from)) throw new Error("应用目标必须是独立的项目工作区。");
		const [first, second] = [from, root].sort();
		return this.serialize(first, () => this.serialize(second, async () => {
			const manifest = await this.taskCheckpoint(from, id, conversationId);
			const { checkpoint, before, after } = manifest;
			if (!paths && checkpoint.excludedFiles) throw new Error("有文件未纳入检查点，请单独选择要应用的文件。");
			const selected = paths ?? checkpoint.changes.map((change) => change.path);
			const reverted: string[] = [];
			// Older clients discarded files without recording the decision. Also covers interruption
			// between restoring a file and saving its discard record. Archived worktrees have no live source.
			const exists = await lstat(from).then(() => true, (error) => {
				if (code(error) === "ENOENT") return false;
				throw error;
			});
			const known = new Set(checkpoint.changes.map((change) => change.path));
			for (const path of selected) {
				if (!known.has(path)) throw new Error("请选择当前任务改动中的路径。");
				if (exists && equal(await this.inspect(from, path), before[path] ?? missing)) reverted.push(path);
			}
			const ignored = new Set(reverted);
			const result = await this.transfer(root, checkpoint, before, after, selected.filter(path => !ignored.has(path)), true);
			result.skipped.push(...reverted);
			return result;
		}));
	}

	/** Discard an external task's selected net changes without rewriting its turn checkpoints. */
	async discardTaskChanges(project: string, id: string, taskId: string, paths?: string[]): Promise<GitRestoreResult> {
		const root = await this.projectRoot(project);
		return this.serialize(root, async () => {
			const manifest = await this.taskCheckpoint(root, id, taskId);
			if (!paths && manifest.checkpoint.excludedFiles) throw new Error("有文件未纳入检查点，请单独选择要丢弃的文件。");
			const result = await this.transfer(root, manifest.checkpoint, manifest.after, manifest.before, paths);
			const discarded = [...result.restored, ...result.skipped];
			if (result.status !== "conflict" && discarded.length) {
				const sealed = await this.load(root, id, taskId);
				sealed.discardedTaskPaths = [...new Set([...(sealed.discardedTaskPaths ?? []), ...discarded])];
				await this.save(sealed);
			}
			return result;
		});
	}

	private async transfer(
		root: string, checkpoint: GitCheckpoint, expected: Record<string, Entry>,
		desired: Record<string, Entry>, paths?: string[], applying = false,
	): Promise<GitRestoreResult> {
		const changed = new Set(checkpoint.changes.map((item) => item.path));
		const selected = [...new Set(paths ?? changed)];
		for (const path of selected) {
			checkPath(path);
			if (!changed.has(path)) throw new Error("只能恢复此快照中实际发生变化的路径。");
		}
		const conflicts: GitRestoreConflict[] = [];
		const skipped: string[] = [];
		const restored: string[] = [];
		if (!applying && (await this.head(root)) !== checkpoint.afterHead)
			conflicts.push({ path: "", reason: "Git HEAD 已在快照结束后改变，请先回到原分支／提交。" });
		const states = new Map<string, Entry>();
		for (const path of selected) {
			try {
				const current = await this.inspect(root, path);
				states.set(path, current);
				if (equal(current, desired[path] ?? missing)) skipped.push(path);
				else if (!equal(current, expected[path] ?? missing))
					conflicts.push({ path, reason: "文件在快照结束后又被修改，已保留当前内容。" });
				const before = desired[path] ?? missing;
				if (before.kind === "file" || before.kind === "symlink") {
					const bytes = await this.bytes(before);
					if (applying && before.kind === "symlink") {
						const link = bytes.toString();
						const destination = resolve(root, dirname(path), link);
						const canonical = await this.queryRoot(destination);
						if (isAbsolute(link) || [destination, canonical].some((target) =>
							!inside(root, target) || relative(root, target).split(sep).some((part) => part.toLowerCase() === ".git")))
							throw new Error("任务中的符号链接指向项目外或 Git 元数据。");
					}
				}
			} catch (error) {
				conflicts.push({ path, reason: error instanceof Error ? error.message : String(error) });
			}
		}
		const selectedSet = new Set(selected);
		for (const path of selected) {
			if (skipped.includes(path)) continue;
			const before = desired[path] ?? missing;
			const current = states.get(path);
			if (current?.kind === "directory" && before.kind !== "directory") {
				for (const child of await this.descendants(root, path)) {
					if (!selectedSet.has(child) || (desired[child] ?? missing).kind !== "missing") {
						conflicts.push({ path, reason: `目录包含未选择恢复或快照之外的路径：${child}` });
						break;
					}
				}
			}
			for (const parent of parents(path)) {
				const actual = await this.inspect(root, parent);
				if (
					actual.kind !== "missing" &&
					actual.kind !== "directory" &&
					(!selectedSet.has(parent) || desired[parent]?.kind !== "directory")
				) {
					conflicts.push({ path, reason: `父路径不是安全目录：${parent}` });
					break;
				}
			}
		}
		if (conflicts.length)
			return { status: "conflict", checkpoint: checkpoint, restored, skipped, conflicts };
		const removed = new Set<string>();
		const pending = selected.filter((path) => !skipped.includes(path));
		try {
			for (const path of [...pending].sort(deepestFirst)) {
				const before = desired[path] ?? missing;
				const current = states.get(path)!;
				if (current.kind !== "missing" && (before.kind === "missing" || current.kind !== before.kind)) {
					await this.assertCurrent(root, path, expected[path] ?? missing);
					await this.safeParents(root, path);
					if (current.kind === "directory") await rmdir(join(root, path));
					else await unlink(join(root, path));
					removed.add(path);
				}
			}
			for (const path of [...pending].sort((a, b) => deepestFirst(b, a))) {
				const before = desired[path] ?? missing;
				if (before.kind === "missing") {
					restored.push(path);
					continue;
				}
				await this.safeParents(root, path, desired);
				await this.assertCurrent(root, path, removed.has(path) ? missing : (expected[path] ?? missing));
				if (before.kind === "directory") {
					await mkdir(join(root, path), { recursive: false, mode: before.mode }).catch(
						(error: NodeJS.ErrnoException) => {
							if (error.code !== "EEXIST") throw error;
						},
					);
					await chmod(join(root, path), before.mode);
				} else if (before.kind === "file" || before.kind === "symlink")
					await this.replace(root, path, before, removed.has(path) ? missing : (expected[path] ?? missing));
				restored.push(path);
			}
		} catch (error) {
			conflicts.push({
				path: pending.find((path) => !restored.includes(path)) ?? "",
				reason: error instanceof Error ? error.message : String(error),
			});
		}
		return {
			status: conflicts.length ? "partial" : restored.length ? "restored" : "unchanged",
			checkpoint, restored, skipped, conflicts,
		};
	}

	private async projectRoot(project: string, signal?: AbortSignal): Promise<string> {
		signal?.throwIfAborted();
		const root = await realpath(project);
		if (!(await lstat(root)).isDirectory()) throw new Error("项目路径必须是目录。");
		if (inside(root, this.dataDir)) throw new Error("快照存储目录必须位于项目目录之外。");
		await exec("git", ["rev-parse", "--show-toplevel"], { cwd: root, timeout: 10000, signal });
		await mkdir(join(this.dataDir, "blobs"), { recursive: true, mode: 0o700 });
		return root;
	}

	private async queryRoot(project: string): Promise<string> {
		// Archives remain readable after an owned Worktree is removed. Resolve surviving ancestors,
		// then require every loaded manifest to match this exact canonical project path.
		const absolute = resolve(project);
		let ancestor = absolute;
		while (true) {
			try {
				return resolve(await realpath(ancestor), relative(ancestor, absolute));
			} catch (error) {
				if (code(error) !== "ENOENT" && code(error) !== "ENOTDIR") throw error;
				const parent = dirname(ancestor);
				if (parent === ancestor) throw error;
				ancestor = parent;
			}
		}
	}

	private serialize<T>(project: string, action: () => Promise<T>): Promise<T> {
		const result = (this.operations.get(project) ?? Promise.resolve()).then(action);
		const done = result.then(
			() => {},
			() => {},
		);
		this.operations.set(project, done);
		void done.then(() => {
			if (this.operations.get(project) === done) this.operations.delete(project);
		});
		return result;
	}

	private directory(project: string): string {
		return join(this.dataDir, hash(Buffer.from(project)));
	}

	private async head(project: string, signal?: AbortSignal): Promise<string | undefined> {
		try {
			return (await exec("git", ["rev-parse", "--verify", "HEAD"], { cwd: project, timeout: 10000, signal })).stdout.trim();
		} catch (error) {
			if ((error as { code?: number }).code === 128) return undefined;
			throw error;
		}
	}

	private async capture(project: string, include: string[] = [], signal?: AbortSignal): Promise<Record<string, Entry>> {
		return this.capturePaths(project, await this.snapshotPaths(project, include, signal), signal);
	}

	private async snapshotPaths(project: string, include: string[], signal?: AbortSignal): Promise<Set<string>> {
		signal?.throwIfAborted();
		const { stdout } = await exec("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "."], {
			cwd: project,
			maxBuffer: 16 * 1024 * 1024,
			timeout: 10000,
			signal,
		});
		const paths = new Set(include);
		for (const record of stdout.split("\0")) {
			if (!record || record.split("/").some((part) => part.toLowerCase() === ".git")) continue;
			// ls-files reports an untracked worktree or embedded repository as "dir/".
			// Strip only this Git record marker, never normalize paths submitted for restore.
			const path = record.endsWith("/") ? record.slice(0, -1) : record;
			checkInventoryName(path);
			paths.add(path);
			for (const parent of parents(path)) paths.add(parent);
		}
		if (paths.size > maxEntries) throw new Error("快照路径超过 50000 项，请先配置 Git 忽略规则。");
		return paths;
	}

	private async capturePaths(project: string, paths: Set<string>, signal?: AbortSignal, persist = true): Promise<Record<string, Entry>> {
		if (paths.size > maxEntries) throw new Error("快照路径超过 50000 项，请先配置 Git 忽略规则。");
		const result: Record<string, Entry> = Object.create(null);
		const plainDirectories: PlainDirectories = new Map();
		let size = 0;
		for (const path of [...paths].sort()) {
			signal?.throwIfAborted();
			// A previously recorded child (or an index entry) can still be listed inside
			// a newly created repository. Its contents belong to the other checkout.
			if (parents(path).some(parent => result[parent]?.kind === "excluded")) continue;
			const entry = path.includes("\\") ? excluded
				: await this.inspect(project, path, persist, maxSnapshotBytes - size, signal, plainDirectories);
			if (entry.kind === "file" || entry.kind === "symlink") size += entry.size;
			result[path] = entry;
		}
		return result;
	}

	private async inspect(
		project: string, path: string, persist = false, remainingBytes = MAX_CHECKPOINT_FILE_BYTES,
		signal?: AbortSignal, plainDirectories?: PlainDirectories,
	): Promise<Entry> {
		checkPath(path);
		for (const parent of parents(path)) {
			try {
				const folder = join(project, parent);
				// Check each ancestor again even on cache hits: a sibling may have
				// replaced the directory with a symlink or initialized a repository.
				const stat = await lstat(folder, { bigint: true });
				if (!stat.isDirectory()) return missing;
				const seen = plainDirectories?.get(folder);
				if (seen && seen.dev === stat.dev && seen.ino === stat.ino &&
					seen.ctimeNs === stat.ctimeNs && seen.mtimeNs === stat.mtimeNs &&
					seen.size === stat.size && seen.nlink === stat.nlink) continue;
				if (await hasGitMetadata(folder)) return excluded;
				plainDirectories?.set(folder, stat);
			} catch (error) {
				if (code(error) === "ENOENT" || code(error) === "ENOTDIR") return missing;
				throw error;
			}
		}
		const target = join(project, path);
		let info;
		try {
			info = await lstat(target);
		} catch (error) {
			if (code(error) === "ENOENT" || code(error) === "ENOTDIR") return missing;
			throw error;
		}
		const mode = info.mode & 0o777;
		if (info.isDirectory()) return await hasGitMetadata(target) ? excluded : { kind: "directory", mode };
		let bytes: Buffer;
		let kind: "file" | "symlink";
		if (info.isSymbolicLink()) {
			kind = "symlink";
			bytes = Buffer.from(await readlink(target));
		} else if (info.isFile()) {
			kind = "file";
			if (info.size > Math.min(MAX_CHECKPOINT_FILE_BYTES, remainingBytes)) return excluded;
			const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
			try {
				const before = await handle.stat();
				bytes = await handle.readFile({ signal });
				const after = await handle.stat();
				if (
					before.ino !== info.ino ||
					before.size !== info.size ||
					before.mtimeMs !== info.mtimeMs ||
					before.mode !== info.mode ||
					before.size !== after.size ||
					before.mtimeMs !== after.mtimeMs ||
					before.mode !== after.mode
				)
					throw new Error(`文件 ${path} 在快照读取时发生变化，请重试。`);
			} finally {
				await handle.close();
			}
		} else throw new Error(`不支持为特殊文件创建快照：${path}`);
		signal?.throwIfAborted();
		if (bytes.length > Math.min(MAX_CHECKPOINT_FILE_BYTES, remainingBytes)) return excluded;
		const digest = hash(bytes);
		if (persist)
			await writeFile(join(this.dataDir, "blobs", digest), bytes, { flag: "wx", mode: 0o600 }).catch(
				(error: NodeJS.ErrnoException) => {
					if (error.code !== "EEXIST") throw error;
				},
			);
		return { kind, mode, hash: digest, size: bytes.length, binary: bytes.includes(0) };
	}

	private async descendants(project: string, path: string): Promise<string[]> {
		const result: string[] = [];
		for (const entry of await readdir(join(project, path), { withFileTypes: true })) {
			const child = `${path}/${entry.name}`;
			result.push(child);
			// A new, non-restorable child causes preflight to reject removing its
			// parent. Never enumerate a nested checkout or an unsupported name.
			if (entry.name.includes("\\") || entry.name.toLowerCase() === ".git" ||
				(entry.isDirectory() && await hasGitMetadata(join(project, child)))) return result;
			checkPath(child);
			if (entry.isDirectory()) result.push(...(await this.descendants(project, child)));
			if (result.length > maxEntries) throw new Error("目录包含过多路径，无法安全恢复。");
		}
		return result;
	}

	private async safeParents(project: string, path: string, baseline?: Record<string, Entry>): Promise<void> {
		for (const parent of parents(path)) {
			try {
				const info = await lstat(join(project, parent));
				if (!info.isDirectory()) throw new Error(`父路径不是安全目录：${parent}`);
				if (await hasGitMetadata(join(project, parent))) throw new Error(`无法恢复嵌套仓库中的文件：${parent}`);
			} catch (error) {
				if (code(error) !== "ENOENT" || !baseline) throw error;
				const entry = baseline[parent];
				const mode = entry?.kind === "directory" ? entry.mode : 0o755;
				await mkdir(join(project, parent), { mode });
				await chmod(join(project, parent), mode);
			}
		}
		if (!inside(project, await realpath(dirname(join(project, path))))) throw new Error("恢复路径指向项目目录之外。");
	}

	private async assertCurrent(project: string, path: string, expected: Entry): Promise<void> {
		if (!equal(await this.inspect(project, path), expected))
			throw new Error(`恢复过程中 ${path} 又发生变化，已停止恢复。`);
	}

	private async bytes(entry: Extract<Entry, { kind: "file" | "symlink" }>): Promise<Buffer> {
		const bytes = await readFile(join(this.dataDir, "blobs", entry.hash));
		if (bytes.length !== entry.size || hash(bytes) !== entry.hash) throw new Error("快照数据损坏，未恢复文件。");
		return bytes;
	}

	private async replace(
		project: string,
		path: string,
		entry: Extract<Entry, { kind: "file" | "symlink" }>,
		expected: Entry,
	): Promise<void> {
		const target = join(project, path);
		const temporary = join(dirname(target), `.pi-restore-${randomUUID()}`);
		try {
			const bytes = await this.bytes(entry);
			if (entry.kind === "symlink") await symlink(bytes.toString(), temporary);
			else await writeFile(temporary, bytes, { flag: "wx", mode: entry.mode });
			if (entry.kind === "file") await chmod(temporary, entry.mode);
			await this.safeParents(project, path);
			await this.assertCurrent(project, path, expected);
			await rename(temporary, target);
		} finally {
			await rm(temporary, { force: true });
		}
	}

	private async save(manifest: Manifest): Promise<void> {
		const directory = this.directory(manifest.checkpoint.project);
		await mkdir(directory, { recursive: true, mode: 0o700 });
		const destination = join(directory, `${manifest.checkpoint.id}.json`);
		const temporary = `${destination}.${randomUUID()}.tmp`;
		try {
			await writeFile(temporary, JSON.stringify(manifest), { flag: "wx", mode: 0o600 });
			await rename(temporary, destination);
		} finally {
			await rm(temporary, { force: true });
		}
	}

	private async checkpointIds(root: string): Promise<string[]> {
		const names = await readdir(this.directory(root)).catch((error: unknown) => {
			if (code(error) === "ENOENT") return [];
			throw error;
		});
		return names.filter((name) => /^[a-f0-9-]{36}\.json$/.test(name)).map((name) => name.slice(0, -5));
	}

	private async taskCheckpoint(root: string, id: string, taskId: string): Promise<SealedCheckpoint> {
		const selected = await this.load(root, id, taskId);
		if (!selected.after) throw new Error("任务检查点尚未封存。");
		if (selected.checkpoint.kind) throw new Error("请选择外部任务的轮次检查点。");
		let baseline = selected;
		for (const candidateId of await this.checkpointIds(root)) {
			if (candidateId === id) continue;
			const candidate = await this.load(root, candidateId);
			if (candidate.checkpoint.conversationId === taskId && !candidate.checkpoint.kind &&
				candidate.checkpoint.createdAt < baseline.checkpoint.createdAt)
				baseline = candidate;
		}
		// Never apply, discard or review a partial patch as if it covered the full task.
		if ((externalTurn(baseline) ?? 1) > 1)
			throw new Error("任务首轮检查点已丢失，无法确认完整差异。请在 Git 中核对工作区。");
		const sealed = { ...selected, after: selected.after };
		if (!selected.discardedTaskPaths?.length)
			return baseline === selected ? sealed : this.withBaseline(sealed, baseline);
		// Project the user's decisions onto the cumulative result only.
		const after = Object.assign(Object.create(null), sealed.after) as Record<string, Entry>;
		for (const path of selected.discardedTaskPaths) after[path] = baseline.before[path] ?? missing;
		return this.withBaseline({ ...sealed, after }, baseline);
	}

	private withBaseline(manifest: SealedCheckpoint, baseline: Manifest): SealedCheckpoint {
		const before = baseline.before;
		const excluded = excludedPaths(before, manifest.after);
		return {
			...manifest,
			before,
			checkpoint: {
				...manifest.checkpoint,
				beforeHead: baseline.checkpoint.beforeHead,
				changes: changes(before, manifest.after, excluded),
				excludedFiles: excluded.size || undefined,
				restoredPaths: [],
			},
		};
	}

	private async load(project: string, id: string, conversationId?: string): Promise<Manifest> {
		if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("快照 ID 无效。");
		const input: unknown = JSON.parse(await readFile(join(this.directory(project), `${id}.json`), "utf8"));
		const manifest = validateManifest(input, project, id);
		if (conversationId !== undefined && manifest.checkpoint.conversationId !== conversationId)
			throw new Error("检查点不属于当前会话。");
		return manifest;
	}

	private async fileDiff(path: string, before: Entry, after: Entry, signal?: AbortSignal): Promise<{ diff: string; truncated: boolean }> {
		if (before.kind === "excluded" || after.kind === "excluded") throw new Error("此路径未纳入快照。");
		if (before.kind === "directory" || after.kind === "directory") {
			const summary = `${JSON.stringify(path)} 路径类型：${before.kind} → ${after.kind}`;
			if (!hasFileSide(before.kind, after.kind)) return { diff: summary, truncated: false };
			// Children have separate diffs. Render the file side as a deletion or addition.
			const file = await this.fileDiff(path, before.kind === "directory" ? missing : before,
				after.kind === "directory" ? missing : after, signal);
			return { diff: summary + "\n" + file.diff, truncated: file.truncated };
		}
		const temporary = await mkdtemp(join(tmpdir(), "pi-checkpoint-diff-"));
		try {
			for (const [name, entry] of [
				["before", before],
				["after", after],
			] as const) {
				signal?.throwIfAborted();
				if (entry.kind === "missing") continue;
				const bytes = await this.bytes(entry);
				if (entry.kind === "symlink") await symlink(bytes.toString(), join(temporary, name));
				else {
					await writeFile(join(temporary, name), bytes);
					await chmod(join(temporary, name), entry.mode);
				}
			}
			const args = [
				"diff",
				"--no-index",
				"--no-ext-diff",
				"--no-textconv",
				"--no-color",
				"--",
				before.kind === "missing" ? "/dev/null" : "before",
				after.kind === "missing" ? "/dev/null" : "after",
			];
			let output: string;
			try {
				output = (await exec("git", args, { cwd: temporary, maxBuffer: 2 * 1024 * 1024, timeout: 10000, signal })).stdout;
			} catch (error) {
				const failure = error as { code?: number | string; stdout?: string };
				if (failure.code === 1) output = failure.stdout ?? "";
				else if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
					return { diff: "差异超过 2 MB，请按文件读取。", truncated: true };
				else throw error;
			}
			let inHunk = false;
			const displayPath = /[\r\n]/.test(path) ? JSON.stringify(path).slice(1, -1) : path;
			output = output
				.split("\n")
				.map((line) => {
					if (line.startsWith("@@ ")) inHunk = true;
					if (inHunk) return line;
					if (line.startsWith("diff --git ")) return `diff --git a/${displayPath} b/${displayPath}`;
					if (line.startsWith("--- ") && before.kind !== "missing") return `--- a/${displayPath}`;
					if (line.startsWith("+++ ") && after.kind !== "missing") return `+++ b/${displayPath}`;
					if (line.startsWith("Binary files ")) return `Binary files a/${displayPath} and b/${displayPath} differ`;
					return line;
				})
				.join("\n");
			return { diff: output, truncated: false };
		} finally {
			await rm(temporary, { recursive: true, force: true });
		}
	}
}

function hasFileSide(before: GitSnapshotChange["beforeKind"], after: GitSnapshotChange["afterKind"]): boolean {
	return before === "file" || before === "symlink" || after === "file" || after === "symlink";
}

function excludedPaths(...states: Record<string, Entry>[]): Set<string> {
	return new Set(states.flatMap((state) => Object.keys(state).filter((path) => state[path].kind === "excluded")));
}

function changes(before: Record<string, Entry>, after: Record<string, Entry>, excluded: Set<string>): GitSnapshotChange[] {
	// Removing a newly added parent would also remove an excluded subtree.
	// Keep that directory in place while allowing its ordinary siblings to restore.
	const protectedParents = new Set([...excluded].flatMap(parents));
	return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().flatMap((path) => {
		const previous = before[path] ?? missing;
		const next = after[path] ?? missing;
		if (previous.kind === "excluded" || next.kind === "excluded" || protectedParents.has(path) ||
			parents(path).some((parent) => excluded.has(parent))) return [];
		if (equal(previous, next)) return [];
		return [
			{
				path,
				status:
					previous.kind === "missing"
						? "added"
						: next.kind === "missing"
							? "deleted"
							: previous.kind !== next.kind
								? "type-changed"
								: "modified",
				beforeKind: previous.kind,
				afterKind: next.kind,
				beforeSize: "size" in previous ? previous.size : 0,
				afterSize: "size" in next ? next.size : 0,
				beforeMode: "mode" in previous ? previous.mode : undefined,
				afterMode: "mode" in next ? next.mode : undefined,
				binary: ("binary" in previous && previous.binary) || ("binary" in next && next.binary),
			},
		];
	});
}
function equal(a: Entry, b: Entry): boolean {
	if (a.kind !== b.kind) return false;
	if (a.kind === "missing" || b.kind === "missing") return true;
	if (a.kind === "excluded" || b.kind === "excluded") return false;
	if (a.mode !== b.mode) return false;
	if (a.kind === "directory" || b.kind === "directory") return true;
	return a.hash === b.hash && a.size === b.size;
}
/** A linked worktree uses a file, a normal checkout a directory. Never follow a metadata link. */
async function hasGitMetadata(directory: string): Promise<boolean> {
	try {
		await lstat(join(directory, ".git"));
		return true;
	} catch (error) {
		if (code(error) === "ENOENT") return false;
		throw error;
	}
}

/** POSIX permits literal backslashes. Preserve such names only as inert exclusion
 * records so they can never become filesystem, diff, or restore targets. */
function checkInventoryName(path: string): void {
	checkPath(path.replaceAll("\\", "_"));
}

function checkPath(path: string): void {
	if (
		!path ||
		path.includes("\0") ||
		isAbsolute(path) ||
		path.includes("\\") ||
		path.split("/").some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git")
	)
		throw new Error("快照文件路径无效或超出项目目录。");
}
function parents(path: string): string[] {
	const parts = path.split("/");
	return parts.slice(0, -1).map((_part, index) => parts.slice(0, index + 1).join("/"));
}
function deepestFirst(a: string, b: string): number {
	return b.split("/").length - a.split("/").length || b.localeCompare(a);
}
function hash(bytes: Buffer): string {
	return createHash("sha256").update(bytes).digest("hex");
}
function code(error: unknown): string | undefined {
	return (error as NodeJS.ErrnoException).code;
}
function inside(root: string, path: string): boolean {
	const part = relative(root, path);
	return part === "" || (!part.startsWith(`..${sep}`) && part !== ".." && !isAbsolute(part));
}
function validateManifest(input: unknown, project: string, id: string): Manifest {
	// Manifest files are an untrusted disk boundary, including every blob name and relative worktree path.
	if (!input || typeof input !== "object") throw new Error("快照格式错误。");
	const value = input as Partial<Manifest>;
	if (
		value.version !== 1 ||
		(value.taskTurn !== undefined && (!Number.isSafeInteger(value.taskTurn) || value.taskTurn < 1)) ||
		!value.checkpoint ||
		value.checkpoint.id !== id ||
		value.checkpoint.project !== project ||
		typeof value.checkpoint.conversationId !== "string" ||
		typeof value.checkpoint.createdAt !== "number" ||
		typeof value.checkpoint.label !== "string" ||
		(value.checkpoint.lastUserEntryId !== undefined && (typeof value.checkpoint.lastUserEntryId !== "string" || !/^[a-zA-Z0-9._-]{1,200}$/.test(value.checkpoint.lastUserEntryId))) ||
		(value.checkpoint.userEntryId !== undefined && (typeof value.checkpoint.userEntryId !== "string" || !/^[a-zA-Z0-9._-]{1,200}$/.test(value.checkpoint.userEntryId))) ||
		(value.checkpoint.kind !== undefined && value.checkpoint.kind !== "discard-undo") ||
		!["pending", "ready", "partially-restored", "restored"].includes(value.checkpoint.status) ||
		!Array.isArray(value.checkpoint.restoredPaths)
	)
		throw new Error("快照元数据无效。");
	if (!value.before) throw new Error("快照缺少任务前状态。");
	for (const key of ["before", "after"] as const) {
		const map = value[key];
		if (map === undefined && key === "after") continue;
		if (!map || typeof map !== "object" || Array.isArray(map) || Object.keys(map).length > maxEntries)
			throw new Error("快照内容无效。");
		const entries: Record<string, Entry> = Object.create(null);
		for (const [path, entry] of Object.entries(map)) {
			if (entry?.kind === "excluded") checkInventoryName(path);
			else checkPath(path);
			if (!entry || typeof entry !== "object" || !["missing", "file", "symlink", "directory", "excluded"].includes(entry.kind))
				throw new Error("快照文件元数据无效。");
			if (entry.kind !== "missing" && entry.kind !== "excluded" && (!Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777))
				throw new Error("快照文件权限无效。");
			if (
				(entry.kind === "file" || entry.kind === "symlink") &&
				(!/^[a-f0-9]{64}$/.test(entry.hash) ||
					!Number.isInteger(entry.size) ||
					entry.size < 0 ||
					entry.size > MAX_CHECKPOINT_FILE_BYTES ||
					typeof entry.binary !== "boolean")
			)
				throw new Error("快照文件内容索引无效。");
			entries[path] = entry;
		}
		value[key] = entries;
	}
	if (value.discardedTaskPaths !== undefined) {
		if (!Array.isArray(value.discardedTaskPaths) || value.discardedTaskPaths.length > maxEntries)
			throw new Error("无效的任务丢弃记录。");
		for (const path of value.discardedTaskPaths) checkPath(path);
	}
	for (const path of value.checkpoint.restoredPaths) checkPath(path);
	const excluded = excludedPaths(value.before, value.after ?? {});
	value.checkpoint.excludedFiles = excluded.size || undefined;
	value.checkpoint.changes = value.after ? changes(value.before, value.after, excluded) : [];
	return value as Manifest;
}
