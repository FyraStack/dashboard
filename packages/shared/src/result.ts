export interface Ok<T> {
	readonly ok: true;
	readonly value: T;
}

export interface Err<E> {
	readonly error: E;
	readonly ok: false;
}

export type Result<T, E = unknown> = Ok<T> | Err<E>;

export function ok(): Ok<void>;
export function ok<T>(value: T): Ok<T>;
export function ok<T>(value?: T): Ok<T | undefined> {
	return { ok: true, value };
}

export function err<const E>(error: E): Err<E> {
	return { ok: false, error };
}

export function unwrapOrThrow<T, E>(result: Result<T, E>, toThrown: (error: E) => unknown): T {
	if (result.ok) {
		return result.value;
	}
	throw toThrown(result.error);
}
