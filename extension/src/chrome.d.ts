declare namespace chrome {
  namespace runtime {
    interface MessageSender {
      tab?: { id?: number; url?: string }
      url?: string
      frameId?: number
    }
    const lastError: { message?: string } | undefined
    function getURL(path: string): string
    function sendMessage<TReq = unknown, TRes = unknown>(message: TReq): Promise<TRes>
    const onMessage: {
      addListener(
        callback: (
          message: unknown,
          sender: MessageSender,
          sendResponse: (response?: unknown) => void
        ) => boolean | void
      ): void
    }
  }

  namespace storage {
    interface StorageArea {
      get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>
      set(items: Record<string, unknown>): Promise<void>
      remove(keys: string | string[]): Promise<void>
    }
    const local: StorageArea
    const onChanged: {
      addListener(
        callback: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void
      ): void
    }
  }

  namespace tabs {
    interface Tab {
      id?: number
      url?: string
    }
    function query(queryInfo: { active?: boolean; currentWindow?: boolean }): Promise<Tab[]>
  }

  namespace i18n {
    function getMessage(messageName: string, substitutions?: string | string[]): string
  }

  namespace downloads {
    interface DownloadOptions {
      url: string
      filename?: string
      saveAs?: boolean
      conflictAction?: 'uniquify' | 'overwrite' | 'prompt'
    }
    function download(options: DownloadOptions): Promise<number>
  }
}
