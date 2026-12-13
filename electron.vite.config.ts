import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    build: { minify: true },
    plugins: [externalizeDepsPlugin()]
  },
  preload: {
    build: { minify: true },
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    plugins: [react()],
    build: {
      minify: true
    }
  }
})
