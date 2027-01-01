/**
 * @module editUrl
 *
 * "Edit this page" links for the documentation pages.
 */
import type * as Preset from '@docusaurus/preset-classic';

type DocsOptions = Exclude<Preset.Options['docs'], false | undefined>;

/** Signature of the function form of the docs plugin's `editUrl` option. */
export type EditUrl = Exclude<NonNullable<DocsOptions['editUrl']>, string>;

const DOCS_APP_URL = 'https://github.com/Aakif-Kohari/CogniPipe/tree/main/apps/docs';

/**
 * Links a hand-written page to its source file. Generated API pages get no link,
 * because their Markdown is gitignored and the link would not exist on GitHub.
 *
 * @param page - The page as the docs plugin describes it.
 * @returns The URL of the source file, or `undefined` for a generated page.
 *
 * @example
 * ```ts
 * docs: { editUrl: editHandWrittenPages }
 * ```
 */
export const editHandWrittenPages: EditUrl = ({ versionDocsDirPath, docPath }) =>
  docPath.startsWith('api/') ? undefined : `${DOCS_APP_URL}/${versionDocsDirPath}/${docPath}`;
