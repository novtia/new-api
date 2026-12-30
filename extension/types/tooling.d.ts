declare module 'bun:test' {
  export function describe(name: string, fn: () => void): void
  export function it(name: string, fn: () => void | Promise<void>): void
  export function expect(actual: unknown): {
    toBe(expected: unknown): void
    toEqual(expected: unknown): void
    toBeGreaterThan(expected: number): void
    toBeNull(): void
    toBeUndefined(): void
    not: {
      toBe(expected: unknown): void
      toBeNull(): void
      toBeUndefined(): void
    }
  }
}

declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string
}

declare module 'node:fs/promises' {
  export function copyFile(src: string, dest: string): Promise<void>
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>
  export function readFile(path: string): Promise<Uint8Array>
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
  export function writeFile(path: string, data: string | Uint8Array): Promise<void>
}

declare module 'node:path' {
  const path: {
    dir?: string
    join(...paths: string[]): string
    resolve(...paths: string[]): string
  }
  export default path
}

declare module 'node:crypto' {
  export function createHash(algorithm: string): {
    update(data: Uint8Array | string): {
      digest(encoding: 'hex'): string
    }
  }
}

declare module 'node:zlib' {
  export function crc32(data: Uint8Array): number
  export function deflateRawSync(data: Uint8Array, options?: { level?: number }): Uint8Array
  export function deflateSync(data: Uint8Array, options?: { level?: number }): Uint8Array
  export function gzipSync(data: Uint8Array): Uint8Array
}

interface ImportMeta {
  dir: string
}

declare const Bun: {
  build(config: {
    entrypoints: string[]
    outdir: string
    target: 'browser'
    format: 'esm' | 'iife'
    minify: boolean
    sourcemap: 'none'
  }): Promise<{
    success: boolean
    logs: Array<{ message: string }>
  }>
}

declare const process: {
  argv: string[]
  env: Record<string, string | undefined>
  exit(code?: number): never
}
