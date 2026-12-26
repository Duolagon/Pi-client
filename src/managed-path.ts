import { createHash, randomUUID } from "node:crypto";
import { link, lstat, readFile, mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

function inside(root: string, path: string): boolean {
	const part = relative(root, path);
	return part === "" || (!part.startsWith(`..${sep}`) && part !== ".." && !isAbsolute(part));
}

function segment(value: string): string {
	if (!value || /[\0/\\:]/.test(value) || value === "." || value === "..")
		throw new Error("配置路径段无效。");
	return value;
}

/**
 * Resolve a directory below a trusted base without following symlinked config
 * directories. Returns undefined when the directory is absent and create=false.
 */
export async function managedDirectory(
	base: string,
	segments: string[],
	create: boolean,
): Promise<string | undefined> {
	let root: string;
	try {
		root = await realpath(base);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		if (!create) return undefined;
		await mkdir(base, { recursive: true, mode: 0o700 });
		root = await realpath(base);
	}
	let current = root;
	for (const name of segments) {
		const next = join(current, segment(name));
		let info;
		try {
			info = await lstat(next);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			if (!create) return undefined;
			// Concurrent writers can both observe ENOENT. Validate the winning entry below.
			await mkdir(next, { mode: 0o700 }).catch((mkdirError: NodeJS.ErrnoException) => {
				if (mkdirError.code !== "EEXIST") throw mkdirError;
			});
			info = await lstat(next);
		}
		if (info.isSymbolicLink()) throw new Error("配置目录不能是符号链接。");
		if (!info.isDirectory()) throw new Error("配置路径不是目录。");
		const actual = await realpath(next);
		if (!inside(root, actual)) throw new Error("配置路径超出项目目录。");
		current = actual;
	}
	return current;
}

/** Resolve a managed file and reject a symlinked final path. */
export async function managedFile(
	base: string,
	segments: string[],
	file: string,
	create: boolean,
): Promise<string | undefined> {
	const directory = await managedDirectory(base, segments, create);
	if (!directory) return undefined;
	const target = join(directory, segment(file));
	try {
		const info = await lstat(target);
		if (info.isSymbolicLink()) throw new Error("配置文件不能是符号链接。");
		if (!info.isFile()) throw new Error("配置路径不是文件。");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	return target;
}

export function configRevision(content: string): string {
	return createHash("sha256").update(content).digest("hex");
}

export function checkRevision(expected: string | undefined, current: string | undefined) {
	if (!expected && current !== undefined) throw new Error("此位置已有同名配置。请改名，或打开已有配置进行编辑。");
	if (expected && expected !== current) throw new Error("配置已更改或被移除。请保留草稿并重新打开最新版本。");
}

export async function readMatchingConfig(target: string, expected: string): Promise<string> {
	const current = await readFile(target, "utf8").catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") throw new Error("配置已被移除。请保留草稿并重新打开最新版本。");
		throw error;
	});
	checkRevision(expected, configRevision(current));
	return current;
}

/** Replace a validated file using a fresh, exclusively created sibling. */
export async function writeManagedFile(target: string, content: string | Uint8Array, expected?: string | null): Promise<void> {
	const temporary = `${target}.${randomUUID()}.tmp`;
	try {
		await writeFile(temporary, content, { flag: "wx", mode: 0o600 });
		if (expected === null) {
			// Publish a complete new file without clobbering a concurrent create.
			await link(temporary, target).catch((error: NodeJS.ErrnoException) => {
				if (error.code === "EEXIST") throw new Error("此位置已有同名配置，请改名或编辑已有配置。");
				throw error;
			});
		} else {
			if (expected) await readMatchingConfig(target, expected);
			await rename(temporary, target);
		}
	} finally {
		await rm(temporary, { force: true });
	}
}
