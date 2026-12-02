import { defineConfig } from 'vite'
import path from 'path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  // Modo «devtest» (npm run dev:test): frontend de revisión local en :5174 contra el backend de pruebas (backend: npm run dev:test, :4001,
  // base proysocial_test). Solo fija la URL local si no se definió otra; no afecta a `vite dev` ni a las compilaciones normales.
  if (mode === 'devtest') process.env.VITE_API_URL ??= 'http://localhost:4001'
  return {
  plugins: [
    // The React and Tailwind plugins are both required for Make, even if
    // Tailwind is not being actively used – do not remove them
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      // Alias @ to the src directory
      '@': path.resolve(__dirname, './src'),
    },
  },

  // File types to support raw imports. Never add .css, .tsx, or .ts files to this.
  assetsInclude: ['**/*.svg', '**/*.csv'],
}
})
