import tseslint from 'typescript-eslint';

// Colour values live in design/tokens.json only (CLAUDE.md). Web code uses the CSS variables.
const COLOUR = '(#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})($|[^0-9a-zA-Z])|(rgb|hsl|hwb|lab|lch|oklab|oklch)a?[(])';
const message = 'No raw colour values in web code. Use a design token (var(--name)).';

export default tseslint.config(
  { ignores: ['node_modules/**', 'design/**', 'desktop/**'] }, // desktop: the Electron shell (CommonJS) and its generated connector bundle
  ...tseslint.configs.recommended,
  {
    files: ['web/**'],
    rules: {
      'no-restricted-syntax': ['error',
        { selector: `Literal[value=/${COLOUR}/]`, message },
        { selector: `TemplateElement[value.raw=/${COLOUR}/]`, message },
      ],
    },
  },
);
