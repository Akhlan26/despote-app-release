/// <reference types="vite/client" />

interface Window {
  despote: {
    getVersion: () => Promise<string>
  }
}
