export interface StackError<C extends string = string> {
	code: C;
	message: string;
}

export interface FieldError<F extends string, C extends string = 'invalid_field'>
	extends StackError<C> {
	field: F;
}

const thrownStatus = {
	unauthenticated: 401,
	forbidden: 403,
	not_found: 404,
	invalid: 400,
	conflict: 409,
	rate_limited: 429,
	unavailable: 503,
	internal: 500
} as const;

export type ThrownCode = keyof typeof thrownStatus;

class Thrown<C extends ThrownCode> extends Error implements StackError<C> {
	readonly code: C;

	constructor(code: C, message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = 'StackError';
		this.code = code;
	}
}

export class Unauthenticated extends Thrown<'unauthenticated'> {
	constructor(message = 'Authentication required', options?: ErrorOptions) {
		super('unauthenticated', message, options);
	}
}

export class Forbidden extends Thrown<'forbidden'> {
	constructor(message: string, options?: ErrorOptions) {
		super('forbidden', message, options);
	}
}

export class NotFound extends Thrown<'not_found'> {
	constructor(message: string, options?: ErrorOptions) {
		super('not_found', message, options);
	}
}

export class Invalid extends Thrown<'invalid'> {
	constructor(message: string, options?: ErrorOptions) {
		super('invalid', message, options);
	}
}

export class Conflict extends Thrown<'conflict'> {
	constructor(message: string, options?: ErrorOptions) {
		super('conflict', message, options);
	}
}

export class RateLimited extends Thrown<'rate_limited'> {
	constructor(message: string, options?: ErrorOptions) {
		super('rate_limited', message, options);
	}
}

export class Unavailable extends Thrown<'unavailable'> {
	constructor(message: string, options?: ErrorOptions) {
		super('unavailable', message, options);
	}
}

export function readStackError(value: unknown): StackError<ThrownCode> | null {
	if (
		value instanceof Error &&
		value.name === 'StackError' &&
		'code' in value &&
		typeof value.code === 'string' &&
		Object.hasOwn(thrownStatus, value.code)
	) {
		return { code: value.code as ThrownCode, message: value.message };
	}
	return null;
}

export function httpStatusFor(code: ThrownCode): number {
	return thrownStatus[code];
}
