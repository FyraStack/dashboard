export interface RequestMeta {
	ip?: string;
	url?: string;
	userAgent?: string;
}

export function requestMeta({ headers, url }: Request): RequestMeta {
	const ip = headers.get('cf-connecting-ip') ?? headers.get('x-forwarded-for')?.split(',')[0];
	return {
		ip: ip?.trim() || undefined,
		url,
		userAgent: headers.get('user-agent') ?? undefined
	};
}
