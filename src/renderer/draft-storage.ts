import type { ComposerDraft } from "../composer-draft.ts";

const storeName = "drafts";
let database: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
	return database ??= new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open("pi-composer", 1);
		request.onupgradeneeded = () => request.result.createObjectStore(storeName);
		request.onsuccess = () => {
			const db = request.result;
			db.onclose = () => { database = undefined; };
			db.onversionchange = () => {
				database = undefined;
				db.close();
			};
			resolve(db);
		};
		request.onerror = () => reject(request.error);
	}).catch((error) => {
		database = undefined;
		throw error;
	});
}

export async function readDraft(id: string): Promise<ComposerDraft & { requestId?: string }> {
	const store = (await open()).transaction(storeName).objectStore(storeName);
	const text = store.get([id, "text"]);
	const attachments = store.get([id, "attachments"]);
	const request = store.get([id, "request"]);
	return new Promise((resolve, reject) => {
		store.transaction.oncomplete = () => resolve({ text: text.result ?? "", attachments: attachments.result ?? [], requestId: request.result });
		store.transaction.onabort = () => reject(store.transaction.error);
	});
}

// Each transfer gets its own key. Editing or submitting the text must never
// discard an acknowledgement that has not reached the desktop process.
export async function pendingWithdrawals(id: string): Promise<string[]> {
	const store = (await open()).transaction(storeName).objectStore(storeName);
	const range = IDBKeyRange.bound([id, "withdraw"], [id, "withdraw", []]);
	const result = store.getAll(range);
	return new Promise((resolve, reject) => {
		store.transaction.oncomplete = () => resolve(result.result);
		store.transaction.onabort = () => reject(store.transaction.error);
	});
}

async function commit(write: (store: IDBObjectStore) => void, strict = false) {
	const transaction = (await open()).transaction(storeName, "readwrite", strict ? { durability: "strict" } : undefined);
	return new Promise<void>((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onabort = () => reject(transaction.error);
		try {
			write(transaction.objectStore(storeName));
		} catch (error) {
			// A synchronous put failure (e.g. cloning an attachment) otherwise
			// lets earlier requests commit without the rest of the draft.
			transaction.abort();
			reject(error);
		}
	});
}

export function clearWithdrawal(id: string, transferId: string) {
	return commit(store => store.delete([id, "withdraw", transferId]));
}

/** Save the changed fields together, without rewriting image data at each keystroke. */
export function writeDraft(id: string, patch: Partial<ComposerDraft>, requestId?: string, transferId?: string) {
	return commit(store => {
		// Mark a submitted draft atomically. Any subsequent edit constitutes a new intent.
		if (requestId) store.put(requestId, [id, "request"]);
		else store.delete([id, "request"]);
		for (const field of ["text", "attachments"] as const) {
			const value = patch[field];
			if (value === undefined) continue;
			if (value.length) store.put(value, [id, field]);
			else store.delete([id, field]);
		}
		if (transferId) store.put(transferId, [id, "withdraw", transferId]);
	}, Boolean(transferId));
}
