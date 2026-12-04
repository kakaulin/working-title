/** Design tokens imported from Figma Variables (collections: brand, alias, mapped, responsive). */
const tokens = {
  colors: {
    transparent: 'transparent',
    current: 'currentColor',
    inherit: 'inherit',
    black: '#000000',
    white: '#FFFFFF',
    yellow: {
      100: '#FFFCF0', 200: '#FFF7D8', 300: '#FFEFB2', 400: '#FFE88C', 500: '#FFE066',
      600: '#BFA84C', 700: '#807033', 800: '#403819', 900: '#19160A',
    },
    gray: {
      100: '#F7F7F6', 200: '#EAE9E8', 300: '#D4D4D1', 400: '#AAA9A4', 500: '#797979',
      600: '#555552', 700: '#2B2A29', 800: '#191919', 900: '#111110',
    },
    green: {
      100: '#E9FCE7', 200: '#C6F5C2', 300: '#8DEB84', 400: '#55E248', 500: '#1BD80A',
      600: '#15A208', 700: '#0E6C05', 800: '#073603', 900: '#031601',
    },
    red: {
      100: '#FFEBEB', 200: '#FFCCCC', 300: '#FF9999', 400: '#FF6767', 500: '#FF3333',
      600: '#BF2727', 700: '#801A1A', 800: '#400D0D', 900: '#190505',
    },
    orange: {
      100: '#FFF2E6', 200: '#FFDDBF', 300: '#FFBA7F', 400: '#FF9940', 500: '#FF7700',
      600: '#BF5900', 700: '#803B00', 800: '#401E00', 900: '#190C00',
    },
    neutral: {
      black: '#000000', white: '#FFFFFF', default: '#797979',
      100: '#F7F7F6', 200: '#EAE9E8', 400: '#AAA9A4', 500: '#D4D4D1', 600: '#555552',
      700: '#2B2A29', 800: '#191919', 900: '#111110',
    },
    primary: {
      DEFAULT: '#FFE066',
      100: '#FFFCF0', 200: '#FFF7D8', 300: '#FFEFB2', 400: '#FFE88C', 600: '#BFA84C',
      700: '#807033', 800: '#403819', 900: '#19160A',
    },
    secondary: {
      DEFAULT: '#797979', 100: '#F7F7F6', 200: '#EAE9E8', 400: '#AAA9A4', 500: '#D4D4D1',
      600: '#555552', 700: '#2B2A29', 800: '#191919', 900: '#111110',
    },
    success: { DEFAULT: '#1BD80A', 100: '#E9FCE7', 200: '#C6F5C2', 300: '#8DEB84', 400: '#55E248', 600: '#15A208', 700: '#0E6C05', 800: '#073603', 900: '#031601' },
    error: { DEFAULT: '#FF3333', 100: '#FFEBEB', 200: '#FFCCCC', 300: '#FF9999', 400: '#FF6767', 600: '#BF2727', 700: '#801A1A', 800: '#400D0D', 900: '#190505' },
    warning: { DEFAULT: '#FF7700', 100: '#FFF2E6', 200: '#FFDDBF', 300: '#FFBA7F', 400: '#FF9940', 600: '#BF5900', 700: '#803B00', 800: '#401E00', 900: '#190C00' },
    info: { DEFAULT: '#797979', 100: '#F7F7F6', 200: '#EAE9E8', 400: '#AAA9A4', 500: '#D4D4D1', 600: '#555552', 700: '#2B2A29', 800: '#191919', 900: '#111110' },

    // mapped (dark mode)
    surface: {
      page: '#000000', default: '#191919', primary: '#191919', action: '#FFFCF0',
      hover: '#2B2A29', disabled: '#2B2A29', error: '#400D0D', success: '#073603',
    },
    line: {
      default: '#555552', action: '#FFFCF0', focus: '#FFFCF0', disabled: '#555552', error: '#FF3333',
    },
    ink: {
      primary: '#FFFFFF', body: '#797979', caption: '#797979', action: '#FFFCF0',
      disabled: '#555552', 'on-action': '#000000',
    },
    icon: {
      default: '#F7F7F6', action: '#FFFCF0', disabled: '#797979', 'on-action': '#000000',
    },
  },
  spacing: {
    0: '0px', 2: '2px', 4: '4px', 8: '8px', 12: '12px', 16: '16px', 24: '24px',
    32: '32px', 48: '48px', 64: '64px',
    '3xs': '2px', '2xs': '4px', xs: '8px', sm: '12px', md: '16px', lg: '24px',
    xl: '32px', '2xl': '48px', '3xl': '64px',
  },
  borderRadius: {
    none: '0px', xs: '2px', sm: '4px', md: '8px', lg: '12px', xl: '16px', '2xl': '24px', full: '9999px',
  },
  borderWidth: { DEFAULT: '1px', hairline: '0.5px', thin: '1px', medium: '2px', thick: '4px' },
  fontSize: {
    'heading-h1': ['12.8rem', { lineHeight: '11.6rem' }],
    'heading-h2': ['5.6rem', { lineHeight: '5.8rem' }],
    'heading-h3': ['2.4rem', { lineHeight: '2.8rem', letterSpacing: '0.02em' }],
    'headline-sm': ['1.6rem', { lineHeight: '2rem' }],
    'headline-md': ['1.8rem', { lineHeight: '2.2rem' }],
    'headline-lg': ['2rem', { lineHeight: '2.4rem' }],
    'lead-sm': ['1.6rem', { lineHeight: '2.4rem' }],
    'lead-md': ['2rem', { lineHeight: '2.6rem' }],
    'lead-lg': ['2.4rem', { lineHeight: '3.6rem' }],
    'body-sm': ['1.4rem', { lineHeight: '1.6rem' }],
    'body-md': ['1.6rem', { lineHeight: '2.2rem' }],
    'body-lg': ['1.8rem', { lineHeight: '2.4rem' }],
    'caption-sm': ['1rem', { lineHeight: '1.2rem' }],
    'caption-md': ['1.2rem', { lineHeight: '1.4rem' }],
    'caption-lg': ['1.4rem', { lineHeight: '1.6rem' }],
    'overline-sm': ['1.2rem', { lineHeight: '1.4rem', letterSpacing: '0.016em' }],
    'overline-md': ['1.6rem', { lineHeight: '1.8rem', letterSpacing: '0.016em' }],
    'button-sm': ['1.2rem', { lineHeight: '1.6rem', letterSpacing: '0.016em' }],
    'button-md': ['1.6rem', { lineHeight: '2rem', letterSpacing: '0.016em' }],
  },
  fontFamily: {
    sans: ['Golos UI', 'system-ui', 'Segoe UI', 'sans-serif'],
    display: ['Druk Cyr', 'Arial Black', 'sans-serif'],
  },
  maxWidth: { content: '1408px' },
  letterSpacing: { tight: '-0.01em', normal: '0', wide: '0.016em' },
};

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./public/**/*.html', './public/**/*.js'],
  theme: {
    // Полностью заменяем дефолтную шкалу, чтобы в вёрстке были только токены Figma.
    colors: tokens.colors,
    spacing: { ...tokens.spacing, auto: 'auto', full: '100%', screen: '100vw', px: '1px' },
    borderRadius: tokens.borderRadius,
    borderWidth: tokens.borderWidth,
    fontSize: tokens.fontSize,
    fontFamily: tokens.fontFamily,
    maxWidth: { ...tokens.maxWidth, none: 'none', full: '100%', screen: '100vw', prose: '65ch' },
    letterSpacing: tokens.letterSpacing,
    extend: {
      screens: { sm: '640px', md: '768px', lg: '1024px', xl: '1440px' },
    },
  },
  plugins: [],
};
