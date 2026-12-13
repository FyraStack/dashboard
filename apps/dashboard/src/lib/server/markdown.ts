import { micromark, type Options } from 'micromark';
import {
	gfmAutolinkLiteral,
	gfmAutolinkLiteralHtml
} from 'micromark-extension-gfm-autolink-literal';
import { gfmStrikethrough, gfmStrikethroughHtml } from 'micromark-extension-gfm-strikethrough';

type SyntaxExtension = NonNullable<Options['extensions']>[number];
type TextConstruct = Extract<NonNullable<SyntaxExtension['text']>[number], { tokenize: unknown }>;

const withoutImages = { disable: { null: ['labelStartImage'] } };
const externalLinkAttributes = 'target="_blank" rel="noopener noreferrer nofollow"';

const lineEndingAsHardBreak: TextConstruct = {
	name: 'lineEndingAsHardBreak',
	tokenize(effects, ok, nok) {
		return (code) => {
			if (this.events.at(-1)?.[1].type === 'hardBreakEscape') {
				return nok(code);
			}
			effects.enter('hardBreakTrailing');
			effects.consume(code);
			effects.exit('hardBreakTrailing');
			return ok;
		};
	}
};

const lineEndingsAsHardBreaks: SyntaxExtension = {
	text: { [-5]: lineEndingAsHardBreak, [-4]: lineEndingAsHardBreak, [-3]: lineEndingAsHardBreak }
};

export function renderMarkdown(source: string): string {
	return micromark(source, {
		extensions: [gfmAutolinkLiteral(), gfmStrikethrough(), withoutImages, lineEndingsAsHardBreaks],
		htmlExtensions: [gfmAutolinkLiteralHtml(), gfmStrikethroughHtml()]
	}).replaceAll('<a href=', `<a ${externalLinkAttributes} href=`);
}
