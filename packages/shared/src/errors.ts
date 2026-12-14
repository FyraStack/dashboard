export interface StackError<C extends string = string> {
	code: C;
	message: string;
}

export interface FieldError<F extends string, C extends string = 'invalid_field'>
	extends StackError<C> {
	field: F;
}
