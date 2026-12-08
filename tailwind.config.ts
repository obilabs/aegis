import type { Config } from 'tailwindcss'
import obilabs from '@obilabs/ui-foundation/tailwind-preset'

// Colours come from the shared ObiLabs themes (@obilabs/ui-foundation):
// `brand-*` is the product accent, `slate-*` the neutral scale, and both
// follow the light or dark theme the user picked. Do not add colour scales here.
const config: Config = {
  presets: [obilabs],
  content: [
    './app/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [require('@tailwindcss/typography')],
}

export default config
