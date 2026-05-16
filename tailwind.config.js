/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {},
    letterSpacing: {
      wide: '.16em',
      wider: '.22em',
      widest: '.30em',
    },
    screens: {
      'xs': '450px',
      'sm': '640px',
      'md': '780px',
      'lg': '1025px',
      'xl': '1280px',
      '2xl': '1536px',

    }
  },
  plugins: [],
}