/**
 * @module docusaurus.config
 *
 * Configuration for the CogniPipe documentation site. The site runs in docs-only
 * mode: documentation pages are served from the site root and the blog is off.
 *
 * The API Reference under `docs/api/` is generated from the JSDoc in
 * `packages/*` by `docusaurus-plugin-typedoc` (settings in `typedoc.json`).
 */
import type * as Preset from '@docusaurus/preset-classic';
import type { Config } from '@docusaurus/types';

import { editHandWrittenPages } from './editUrl';
import { withoutApiDocs } from './sidebarItems';

const REPO_URL = 'https://github.com/Aakif-Kohari/CogniPipe';

/** Site configuration read by `docusaurus start` and `docusaurus build`. */
const config: Config = {
  title: 'CogniPipe',
  tagline: 'Code-first workflow automation engine.',
  favicon: 'img/favicon.svg',

  // These are the GitHub Pages defaults for this repository. Where the site is
  // hosted is the maintainer's decision: change `url` and `baseUrl` to match it.
  url: 'https://aakif-kohari.github.io',
  baseUrl: '/CogniPipe/',
  organizationName: 'Aakif-Kohari',
  projectName: 'CogniPipe',

  // Fail the build on any broken link or anchor instead of only warning.
  onBrokenLinks: 'throw',
  onBrokenAnchors: 'throw',
  markdown: {
    hooks: {
      onBrokenMarkdownLinks: 'throw',
    },
  },

  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
  },

  plugins: [
    // Regenerates docs/api/ and its sidebar before the docs plugin reads them.
    // Docusaurus compiles Markdown as MDX, where a bare `<T>` or `{` in a JSDoc
    // sentence is a syntax error, so `sanitizeComments` escapes them. It is set
    // here because only the Markdown renderer knows this option.
    ['docusaurus-plugin-typedoc', { sanitizeComments: true }],

    // package.json declares "type": "module", so webpack would parse the files that
    // Docusaurus generates as strict ES modules. They call require.resolveWeak(), which
    // only exists in automatic module mode, and the build fails without this rule.
    () => ({
      name: 'generated-files-module-type',
      configureWebpack: () => ({
        module: {
          rules: [{ test: /\.js$/, include: /[\\/]\.docusaurus[\\/]/, type: 'javascript/auto' }],
        },
      }),
    }),
  ],

  presets: [
    [
      'classic',
      {
        docs: {
          routeBasePath: '/',
          sidebarPath: './sidebars.ts',
          // sidebars.ts lists the API Reference itself.
          sidebarItemsGenerator: withoutApiDocs,
          editUrl: editHandWrittenPages,
        },
        blog: false,
      } satisfies Preset.Options,
    ],
  ],

  themeConfig: {
    colorMode: {
      respectPrefersColorScheme: true,
    },
    navbar: {
      title: 'CogniPipe',
      items: [
        { to: '/api/', label: 'API', position: 'left' },
        { href: REPO_URL, label: 'GitHub', position: 'right' },
      ],
    },
    footer: {
      style: 'dark',
      links: [{ label: 'GitHub', href: REPO_URL }],
      copyright: `Copyright © ${new Date().getFullYear()} Aakif Kohari. MIT License.`,
    },
    prism: {
      additionalLanguages: ['bash'],
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
