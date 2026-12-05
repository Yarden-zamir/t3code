declare namespace chrome {
  namespace runtime {
    interface MessageSender {
      readonly tab?: tabs.Tab;
      readonly id?: string;
      readonly url?: string;
    }
    interface Manifest {
      readonly version: string;
      readonly name: string;
    }
    const lastError: { readonly message?: string } | undefined;
    function getURL(path: string): string;
    function getManifest(): Manifest;
    function sendMessage<TResponse = unknown>(message: unknown): Promise<TResponse>;
    function openOptionsPage(): Promise<void>;
    const onMessage: {
      addListener(
        callback: (
          message: unknown,
          sender: MessageSender,
          sendResponse: (response?: unknown) => void,
        ) => boolean | undefined | void,
      ): void;
      removeListener(
        callback: (
          message: unknown,
          sender: MessageSender,
          sendResponse: (response?: unknown) => void,
        ) => boolean | undefined | void,
      ): void;
    };
    const onInstalled: {
      addListener(callback: (details: { readonly reason: string }) => void): void;
    };
  }

  namespace storage {
    interface StorageArea {
      get(keys?: string | ReadonlyArray<string> | null): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | ReadonlyArray<string>): Promise<void>;
    }
    const local: StorageArea;
    const session: StorageArea;
  }

  namespace permissions {
    interface Permissions {
      readonly origins?: ReadonlyArray<string>;
      readonly permissions?: ReadonlyArray<string>;
    }
    function contains(permissions: Permissions): Promise<boolean>;
    function request(permissions: Permissions): Promise<boolean>;
    function remove(permissions: Permissions): Promise<boolean>;
  }

  namespace tabs {
    interface Tab {
      readonly id?: number;
      readonly url?: string;
      readonly title?: string;
      readonly active?: boolean;
    }
    function query(queryInfo: {
      readonly active?: boolean;
      readonly currentWindow?: boolean;
      readonly url?: string | ReadonlyArray<string>;
    }): Promise<Array<Tab>>;
    function create(createProperties: { readonly url: string }): Promise<Tab>;
    function sendMessage(tabId: number, message: unknown): Promise<unknown>;
  }

  namespace alarms {
    interface Alarm {
      readonly name: string;
    }
    function create(name: string, alarmInfo: { readonly periodInMinutes: number }): Promise<void>;
    const onAlarm: {
      addListener(callback: (alarm: Alarm) => void): void;
    };
  }

  namespace scripting {
    interface RegisteredContentScript {
      readonly id: string;
      readonly matches?: ReadonlyArray<string>;
      readonly js?: ReadonlyArray<string>;
      readonly runAt?: "document_start" | "document_end" | "document_idle";
      readonly persistAcrossSessions?: boolean;
    }
    function getRegisteredContentScripts(filter?: {
      readonly ids?: ReadonlyArray<string>;
    }): Promise<Array<RegisteredContentScript>>;
    function registerContentScripts(scripts: ReadonlyArray<RegisteredContentScript>): Promise<void>;
    function unregisterContentScripts(filter?: {
      readonly ids?: ReadonlyArray<string>;
    }): Promise<void>;
  }
}
